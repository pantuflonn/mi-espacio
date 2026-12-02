import { config, googleConfigured, loginMode } from "./config";
import { randomId } from "./crypto";
import { db, now } from "./db";
import { isDesktop } from "./escritorio";
import { HttpError, badRequest, notFound } from "./http";
import { bioOf } from "./people";
import { profileOf } from "./profile";
import { isAdmin, plainUser, setSignupOpen, signupOpen, type User } from "./session";
import * as social from "./social";
import type { ReportDTO, ReportReason, SuspendedDTO } from "@/shared/types";

/**
 * Moderation: anyone reports a profile or a comment; the administrator reads the reports,
 * dismisses them, deletes a reported comment or suspends the account (and lifts it later). A
 * suspended account can't sign in and disappears for everyone else; nothing of it is deleted.
 */

const REASONS: Record<ReportReason, string> = {
  spam: "Spam o publicidad",
  acoso: "Acoso o insultos",
  inapropiado: "Contenido inapropiado",
  suplantacion: "Se hace pasar por otra persona",
  otro: "Otro motivo",
};
export const REPORT_REASONS = REASONS;

const DETAILS_MAX = 1000;
const OPEN_REPORTS_PER_DAY = 20;

export function requireAdmin(user: User) {
  if (!isAdmin(user)) throw new HttpError(403, "not_admin", "Solo la cuenta administradora puede hacer esto");
}

function userRow(id: string): (User & { username: string | null; suspended_at: number | null }) | null {
  const r = db().prepare("SELECT id, email, name, picture, username, suspended_at FROM users WHERE id = ?").get(id) as
    | (User & { username: string | null; suspended_at: number | null })
    | undefined;
  return r ?? null;
}

/** A report from the signed-in account about a person (`targetId`) or one of their comments (`commentId`). */
export function report(viewer: User, input: unknown): { id: string } {
  const i = (input ?? {}) as { targetId?: unknown; commentId?: unknown; reason?: unknown; details?: unknown };
  const reason = typeof i.reason === "string" && i.reason in REASONS ? (i.reason as ReportReason) : null;
  if (!reason) throw badRequest("Elegí un motivo");
  const details =
    typeof i.details === "string" ? i.details.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, DETAILS_MAX) : "";

  let targetId: string;
  let commentId: string | null = null;
  let snapshot: string;
  if (typeof i.commentId === "string" && i.commentId) {
    const c = db().prepare("SELECT id, author_id, owner_id, doc_id, body FROM favorite_comments WHERE id = ? AND deleted_at IS NULL").get(i.commentId) as
      | { id: string; author_id: string; owner_id: string; doc_id: string; body: string }
      | undefined;
    if (!c) throw notFound("Ese comentario ya no existe");
    targetId = c.author_id;
    commentId = c.id;
    snapshot = JSON.stringify({ body: c.body, ownerId: c.owner_id, docId: c.doc_id });
  } else if (typeof i.targetId === "string") {
    const t = userRow(i.targetId);
    if (!t) throw notFound("Esa persona no existe");
    targetId = t.id;
    snapshot = JSON.stringify({ name: profileOf(plainUser(t)).displayName, bio: bioOf(plainUser(t)) });
  } else throw badRequest("¿Qué querés reportar?");
  if (targetId === viewer.id) throw badRequest("No podés reportarte a vos mismo");

  // The same report twice is one report.
  const same = db()
    .prepare("SELECT id FROM reports WHERE reporter_id = ? AND target_id = ? AND comment_id IS ? AND status = 'open'")
    .get(viewer.id, targetId, commentId) as { id: string } | undefined;
  if (same) return { id: same.id };
  const today = (db().prepare("SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND created_at > ?").get(viewer.id, now() - 86_400_000) as { n: number }).n;
  if (today >= OPEN_REPORTS_PER_DAY) throw new HttpError(429, "too_many_reports", "Hiciste muchos reportes hoy. Probá de nuevo mañana.");

  const id = randomId(12);
  db()
    .prepare("INSERT INTO reports (id, reporter_id, target_id, comment_id, reason, details, snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, viewer.id, targetId, commentId, reason, details, snapshot, now());
  return { id };
}

interface ReportRow {
  id: string;
  reporter_id: string;
  target_id: string;
  comment_id: string | null;
  reason: ReportReason;
  details: string;
  snapshot: string | null;
  status: ReportDTO["status"];
  created_at: number;
}

function brief(id: string) {
  const u = userRow(id);
  if (!u) return { id, name: "Cuenta eliminada", username: "", suspended: false, isAdmin: false };
  return { id, name: profileOf(plainUser(u)).displayName, username: social.usernameOf(u), suspended: !!u.suspended_at, isAdmin: isAdmin(u) };
}

export function listReports(admin: User, status: "open" | "closed"): ReportDTO[] {
  requireAdmin(admin);
  const rows = db()
    .prepare(status === "open" ? "SELECT * FROM reports WHERE status = 'open' ORDER BY created_at DESC LIMIT 200" : "SELECT * FROM reports WHERE status != 'open' ORDER BY resolved_at DESC LIMIT 100")
    .all() as unknown as ReportRow[];
  return rows.map((r) => {
    let comment: ReportDTO["comment"] = null;
    if (r.comment_id !== null || (r.snapshot && r.snapshot.includes('"docId"'))) {
      let snap: { body?: string; ownerId?: string; docId?: string } = {};
      try {
        snap = JSON.parse(r.snapshot ?? "{}");
      } catch {
        /* keep it empty */
      }
      const live = r.comment_id ? !!db().prepare("SELECT 1 FROM favorite_comments WHERE id = ? AND deleted_at IS NULL").get(r.comment_id) : false;
      comment = { id: r.comment_id, body: snap.body ?? "", live, ownerId: snap.ownerId ?? null, docId: snap.docId ?? null };
    }
    const { isAdmin: _a, suspended: _s, ...reporter } = brief(r.reporter_id);
    void _a;
    void _s;
    return { id: r.id, reason: r.reason, details: r.details, createdAt: r.created_at, status: r.status, reporter, target: brief(r.target_id), comment };
  });
}

/**
 * Closes a report: `dismiss` (nothing wrong), `delete-comment` (the reported comment goes) or
 * `suspend` (the account is suspended; its other open reports close too).
 */
export function resolveReport(admin: User, id: string, input: unknown): void {
  requireAdmin(admin);
  const r = db().prepare("SELECT * FROM reports WHERE id = ?").get(id) as ReportRow | undefined;
  if (!r) throw notFound("Ese reporte no existe");
  const action = (input as { action?: unknown } | null)?.action;
  const t = now();
  if (action === "dismiss") {
    db().prepare("UPDATE reports SET status = 'dismissed', resolved_at = ?, resolved_by = ? WHERE id = ?").run(t, admin.id, id);
    return;
  }
  if (action === "delete-comment") {
    if (!r.comment_id) throw badRequest("Este reporte no es sobre un comentario");
    db().prepare("UPDATE favorite_comments SET deleted_at = ? WHERE (id = ? OR parent_id = ?) AND deleted_at IS NULL").run(t, r.comment_id, r.comment_id);
    db().prepare("UPDATE reports SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE comment_id = ? AND status = 'open'").run(t, admin.id, r.comment_id);
    return;
  }
  if (action === "suspend") {
    suspendAccount(admin, r.target_id, (input as { reason?: unknown }).reason);
    return;
  }
  throw badRequest("Acción inválida");
}

export function suspendAccount(admin: User, userId: string, rawReason: unknown): void {
  requireAdmin(admin);
  const u = userRow(userId);
  if (!u) throw notFound("Esa persona no existe");
  if (u.id === admin.id || isAdmin(u)) throw badRequest("La cuenta administradora no se puede suspender");
  const reason = typeof rawReason === "string" ? rawReason.trim().slice(0, 300) : "";
  social.suspend(u.id, reason);
  db().prepare("UPDATE reports SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE target_id = ? AND status = 'open'").run(now(), admin.id, u.id);
}

export function unsuspendAccount(admin: User, userId: string): void {
  requireAdmin(admin);
  if (!userRow(userId)) throw notFound("Esa persona no existe");
  social.unsuspend(userId);
}

export function suspendedAccounts(admin: User): SuspendedDTO[] {
  requireAdmin(admin);
  const rows = db()
    .prepare("SELECT id, email, name, picture, username, suspended_at, suspended_reason FROM users WHERE suspended_at IS NOT NULL ORDER BY suspended_at DESC")
    .all() as unknown as (User & { username: string | null; suspended_at: number; suspended_reason: string | null })[];
  return rows.map((r) => ({ id: r.id, name: profileOf(plainUser(r)).displayName, username: social.usernameOf(r), since: r.suspended_at, reason: r.suspended_reason ?? "" }));
}

/** What the administrator sees and changes about the app. */
export function adminOverview(admin: User) {
  requireAdmin(admin);
  const accounts = (db().prepare("SELECT COUNT(*) AS n FROM users WHERE email != 'local@localhost'").get() as { n: number }).n;
  const openReports = (db().prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get() as { n: number }).n;
  return {
    login: loginMode(),
    /** The desktop app opens directly with this PC's account: signing in doesn't apply there. */
    desktop: isDesktop(),
    googleConfigured: googleConfigured(),
    storageMode: config.storageMode,
    signupOpen: signupOpen(),
    /** ALLOWED_EMAILS in the settings file decides who may enter: the switch doesn't apply. */
    allowList: config.allowedEmails.length > 0,
    accounts,
    openReports,
  };
}

export function setAdminSettings(admin: User, input: unknown) {
  requireAdmin(admin);
  const i = (input ?? {}) as { signupOpen?: unknown };
  if (i.signupOpen !== undefined) {
    if (typeof i.signupOpen !== "boolean") throw badRequest("Valor inválido");
    setSignupOpen(i.signupOpen);
  }
  return adminOverview(admin);
}
