import { config } from "./config";
import { db, now } from "./db";
import { HttpError } from "./http";
import { accessToken, grantInfo } from "./google/oauth";
import { plainUser, type User } from "./session";
import { DriveStorage } from "./storage/drive";
import type { StorageProvider } from "./storage/types";
import { ensureWorkspace, serialized } from "./workspace";
import { pcCopySoon, pcFollowDocument, pcFollowFolder, pcRestoreDocument, pcRestoreFolder } from "./pc-folder";
import { publishIfShown, publishSoonIfAny } from "./cloud/publish";
import type { DocStorageDTO, StorageChoice } from "@/shared/types";

/**
 * Where each document is kept in local mode: on this PC (the default), in the user's Google
 * Drive, or in both. «Both» means the PC copy is the one the app works on and, after every save,
 * the same content is copied to Drive (in «Mi Espacio de Trabajo/<carpeta>/», the layout Drive
 * mode uses, so a Drive-mode server could open it). «Drive» means the content lives only in
 * Drive and the app reads and saves it there.
 *
 * The Drive copy is never overwritten when it changed outside the app (its revision moved on):
 * the document is marked «conflict» and the user decides. Turning Drive off for a document
 * leaves its last copy in Drive as it is; nothing in Drive is deleted except when the document
 * itself is deleted (then its copy goes to Drive's trash, recoverable there for 30 days).
 */

export interface MirrorRow {
  id: string;
  user_id: string;
  folder_id: string;
  title: string;
  ext: string;
  mime: string;
  remote_id: string;
  content_version: number;
  storage_choice: string;
  drive_id: string | null;
  drive_revision: string | null;
  drive_version: number | null;
  drive_status: string | null;
  drive_error: string | null;
  drive_synced_at: number | null;
}

const CHOICES = new Set<StorageChoice>(["local", "drive", "both"]);

export function isLocalFirst(): boolean {
  return config.storageMode === "local";
}

export function saveAllOn(userId: string): boolean {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'storage.driveAll'").get(userId) as { value: string } | undefined;
  return row?.value === "1";
}

export function effectiveChoice(userId: string, choice: string): StorageChoice {
  const c = (CHOICES.has(choice as StorageChoice) ? choice : "local") as StorageChoice;
  return c === "local" && saveAllOn(userId) ? "both" : c;
}

export function storageDTO(r: Pick<MirrorRow, "user_id" | "storage_choice" | "drive_id" | "drive_status" | "drive_error" | "drive_synced_at">): DocStorageDTO | undefined {
  if (!isLocalFirst()) return undefined;
  const choice = (CHOICES.has(r.storage_choice as StorageChoice) ? r.storage_choice : "local") as StorageChoice;
  const status = r.drive_status === "synced" || r.drive_status === "pending" || r.drive_status === "error" || r.drive_status === "conflict" ? r.drive_status : null;
  return {
    choice,
    effective: effectiveChoice(r.user_id, choice),
    drive: { status, error: r.drive_error, syncedAt: r.drive_synced_at, hasCopy: !!r.drive_id },
  };
}

export function driveStorage(userId: string): StorageProvider {
  return new DriveStorage((force) => accessToken(userId, "drive", force));
}

function requireDrive(userId: string) {
  if (!grantInfo(userId, "drive").connected) throw new HttpError(409, "drive_not_connected", "Conectá Google Drive en Conexiones para guardar documentos ahí.");
}

function row(userId: string, docId: string): MirrorRow | undefined {
  return db().prepare("SELECT * FROM documents WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(docId, userId) as MirrorRow | undefined;
}

function setStatus(docId: string, status: string | null, error: string | null = null) {
  db().prepare("UPDATE documents SET drive_status = ?, drive_error = ? WHERE id = ?").run(status, error, docId);
}

// ---------- the copy's place in Drive ----------

const rootPending = new Map<string, Promise<string>>();

/** «Mi Espacio de Trabajo» in the user's Drive: found again (made by the app earlier) or created. */
async function mirrorRoot(user: User, drive: StorageProvider): Promise<string> {
  const known = db().prepare("SELECT root_id FROM drive_mirrors WHERE user_id = ?").get(user.id) as { root_id: string } | undefined;
  if (known) {
    const meta = await drive.getMeta(known.root_id).catch((e) => (e instanceof HttpError && e.status === 404 ? null : Promise.reject(e)));
    if (meta && !meta.trashed) return known.root_id;
    db().prepare("DELETE FROM drive_mirrors WHERE user_id = ?").run(user.id);
    db().prepare("UPDATE folders SET drive_id = NULL WHERE user_id = ?").run(user.id);
  }
  const pending = rootPending.get(user.id);
  if (pending) return pending;
  const p = (async () => {
    const roots = (await drive.findByAppProperty("wsRole", "root", true)).filter((r) => !r.trashed).sort((a, b) => a.modifiedTime - b.modifiedTime);
    const root = roots[0] ?? (await drive.createFolder(config.driveRootName, null, { wsRole: "root" }));
    db().prepare("INSERT OR REPLACE INTO drive_mirrors (user_id, root_id, created_at) VALUES (?, ?, ?)").run(user.id, root.id, now());
    return root.id;
  })().finally(() => rootPending.delete(user.id));
  rootPending.set(user.id, p);
  return p;
}

const folderPending = new Map<string, Promise<string>>();

/** The Drive folder that holds the copies of a folder's documents. */
async function mirrorFolder(user: User, drive: StorageProvider, folderId: string, depth = 0): Promise<string> {
  const f = db().prepare("SELECT id, name, drive_id, sort_index, parent_id FROM folders WHERE id = ? AND user_id = ?").get(folderId, user.id) as
    | { id: string; name: string; drive_id: string | null; sort_index: number; parent_id: string | null }
    | undefined;
  if (!f) throw new HttpError(404, "not_found", "La carpeta no existe");
  if (f.drive_id) {
    const meta = await drive.getMeta(f.drive_id).catch((e) => (e instanceof HttpError && e.status === 404 ? null : Promise.reject(e)));
    if (meta && !meta.trashed) return f.drive_id;
  }
  const pending = folderPending.get(f.id);
  if (pending) return pending;
  const p = (async () => {
    // A folder inside another goes inside that one's copy, as in the app.
    const rootId = f.parent_id && depth < 12 ? await mirrorFolder(user, drive, f.parent_id, depth + 1) : await mirrorRoot(user, drive);
    const existing = (await drive.findByAppProperty("wsId", f.id, true)).find((x) => !x.trashed && x.parents.includes(rootId));
    const folder = existing ?? (await drive.createFolder(f.name, rootId, { wsRole: "folder", wsId: f.id, wsSort: String(f.sort_index) }));
    db().prepare("UPDATE folders SET drive_id = ? WHERE id = ?").run(folder.id, f.id);
    return folder.id;
  })().finally(() => folderPending.delete(f.id));
  folderPending.set(f.id, p);
  return p;
}

// ---------- copying to Drive ----------

const queues = new Map<string, Promise<unknown>>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const attempts = new Map<string, number>();
const RETRY_MS = [10_000, 30_000, 60_000, 300_000, 900_000];

function queued<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

function userOf(userId: string): User | null {
  const r = db().prepare("SELECT id, email, name, picture FROM users WHERE id = ?").get(userId) as User | undefined;
  return r ? plainUser(r) : null;
}

/**
 * Copies the document to Drive soon (after a short pause, so a burst of autosaves makes one
 * upload). Called after every save of a document that is also kept in Drive.
 */
export function schedulePush(userId: string, docId: string, delayMs = 2500) {
  // Its readable copy in Documentos › Miiseik documentos, too; and its copy in the cloud if it is
  // shown on the profile.
  pcCopySoon(userId, docId);
  publishIfShown(userId, docId);
  if (!isLocalFirst()) return;
  const r = row(userId, docId);
  if (!r || effectiveChoice(userId, r.storage_choice) !== "both") return;
  if (r.drive_status !== "conflict") setStatus(docId, "pending");
  clearTimeout(timers.get(docId));
  timers.set(
    docId,
    setTimeout(() => {
      timers.delete(docId);
      const user = userOf(userId);
      if (user) pushNow(user, docId).catch(() => undefined);
    }, delayMs),
  );
}

/** Copies the current content to Drive now. Resolves once the copy is done (or marked failed). */
export function pushNow(user: User, docId: string, opts: { replaceChanged?: boolean } = {}): Promise<void> {
  return queued(`mirror:${docId}`, async () => {
    const r = row(user.id, docId);
    if (!r || effectiveChoice(user.id, r.storage_choice) !== "both") return;
    if (r.drive_status === "conflict" && !opts.replaceChanged) return;
    if (!grantInfo(user.id, "drive").connected) {
      setStatus(docId, "error", "Google Drive no está conectado: conectalo en Conexiones.");
      return;
    }
    try {
      const drive = driveStorage(user.id);
      const ws = await ensureWorkspace(user);
      const version = r.content_version;
      const bytes = await ws.storage.download(r.remote_id);
      const name = `${r.title}.${r.ext}`;
      if (r.drive_id) {
        const meta = await drive.getMeta(r.drive_id).catch((e) => (e instanceof HttpError && e.status === 404 ? null : Promise.reject(e)));
        if (meta && !meta.trashed) {
          if (!opts.replaceChanged && r.drive_revision && meta.revision && meta.revision !== r.drive_revision) {
            setStatus(docId, "conflict", "La copia en Drive cambió fuera de la aplicación: no se reemplazó.");
            return;
          }
          if (r.drive_version === version && meta.name === name && !opts.replaceChanged) {
            db().prepare("UPDATE documents SET drive_status = 'synced', drive_error = NULL WHERE id = ?").run(docId);
            return;
          }
          const updated = await drive.updateContent(r.drive_id, bytes, r.mime, name);
          db()
            .prepare("UPDATE documents SET drive_revision = ?, drive_version = ?, drive_status = 'synced', drive_error = NULL, drive_synced_at = ? WHERE id = ?")
            .run(updated.revision, version, now(), docId);
          attempts.delete(docId);
          return;
        }
      }
      const folderId = await mirrorFolder(user, drive, r.folder_id);
      const created = await drive.createFile(name, r.mime, bytes, folderId, { wsRole: "document", wsId: r.id });
      db()
        .prepare("UPDATE documents SET drive_id = ?, drive_revision = ?, drive_version = ?, drive_status = 'synced', drive_error = NULL, drive_synced_at = ? WHERE id = ?")
        .run(created.id, created.revision, version, now(), docId);
      attempts.delete(docId);
    } catch (e) {
      const message = e instanceof HttpError ? e.message : "No se pudo copiar a Google Drive.";
      setStatus(docId, "error", message);
      console.warn("[mirror]", docId, message);
      // Network or Drive trouble: try again later. A withdrawn permission waits for the user.
      if (!(e instanceof HttpError && e.status === 401)) {
        const n = attempts.get(docId) ?? 0;
        if (n < RETRY_MS.length) {
          attempts.set(docId, n + 1);
          setTimeout(() => {
            const u = userOf(user.id);
            if (u) pushNow(u, docId).catch(() => undefined);
          }, RETRY_MS[n]);
        }
      }
    }
  });
}

const kicked = new Set<string>();

/** Once per server start and user: finish copies left pending (the server stopped mid-way). */
export function resumePending(userId: string) {
  if (!isLocalFirst() || kicked.has(userId)) return;
  kicked.add(userId);
  const ids = db().prepare("SELECT id FROM documents WHERE user_id = ? AND deleted_at IS NULL AND drive_status IN ('pending', 'error')").all(userId) as { id: string }[];
  ids.forEach((r, i) => schedulePush(userId, r.id, 3000 + i * 500));
}

// ---------- choosing where a document is kept ----------

/**
 * Changes where the document is kept. Moving it to «only Drive» first makes sure Drive has the
 * latest content, and only then removes the copy from this PC.
 */
export async function setStorageChoice(user: User, docId: string, raw: unknown): Promise<void> {
  if (!isLocalFirst()) throw new HttpError(409, "not_local", "En este modo los documentos siempre se guardan en Drive.");
  if (typeof raw !== "string" || !CHOICES.has(raw as StorageChoice)) throw new HttpError(400, "bad_request", "Ubicación inválida");
  const choice = raw as StorageChoice;
  const r = row(user.id, docId);
  if (!r) throw new HttpError(404, "not_found", "El documento no existe");
  if (choice === r.storage_choice) return;
  if (choice !== "local") requireDrive(user.id);
  // The same lock saves use: a save and a change of place never interleave.
  await serialized(`doc:${docId}`, async () => {
    const ws = await ensureWorkspace(user);
    if (r.storage_choice === "drive") {
      // Back to this PC (and maybe Drive too): bring the content from Drive first.
      if (!r.drive_id) throw new HttpError(409, "no_copy", "No se encontró la copia en Drive.");
      requireDrive(user.id);
      const drive = driveStorage(user.id);
      const bytes = await drive.download(r.drive_id);
      const meta = await drive.getMeta(r.drive_id);
      const folder = db().prepare("SELECT remote_id FROM folders WHERE id = ?").get(r.folder_id) as { remote_id: string };
      const local = await ws.storage.createFile(`${r.title}.${r.ext}`, r.mime, bytes, folder.remote_id, { wsRole: "document", wsId: r.id });
      db()
        .prepare(
          "UPDATE documents SET storage_choice = ?, remote_id = ?, remote_revision = ?, drive_revision = ?, drive_version = content_version, drive_status = ?, drive_error = NULL, drive_synced_at = ? WHERE id = ?",
        )
        .run(choice, local.id, local.revision, meta.revision, effectiveChoice(user.id, choice) === "both" ? "synced" : null, now(), docId);
      return;
    }
    db().prepare("UPDATE documents SET storage_choice = ? WHERE id = ?").run(choice, docId);
    if (effectiveChoice(user.id, choice) === "local") {
      // Drive's copy stays as it is; it just stops being updated.
      setStatus(docId, null);
      return;
    }
    db().prepare("UPDATE documents SET storage_choice = 'both' WHERE id = ?").run(docId);
    await pushNow(user, docId);
    const after = row(user.id, docId)!;
    if (choice === "drive") {
      if (after.drive_status !== "synced" || after.drive_version !== after.content_version || !after.drive_id) {
        db().prepare("UPDATE documents SET storage_choice = ? WHERE id = ?").run(r.storage_choice, docId);
        throw new HttpError(502, "copy_failed", `No se pudo copiar a Drive (${after.drive_error ?? "error desconocido"}). El documento sigue en esta PC.`);
      }
      await ws.storage.trash(r.remote_id);
      db().prepare("UPDATE documents SET storage_choice = 'drive', remote_id = '', remote_revision = NULL WHERE id = ?").run(docId);
    } else {
      db().prepare("UPDATE documents SET storage_choice = ? WHERE id = ?").run(choice, docId);
    }
  });
}

/** «Guardar todos los documentos también en Drive», on or off. Off stops copying; nothing is deleted. */
export function setSaveAll(user: User, on: boolean) {
  if (!isLocalFirst()) throw new HttpError(409, "not_local", "En este modo los documentos ya están en Drive.");
  if (on) requireDrive(user.id);
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, 'storage.driveAll', ?)").run(user.id, on ? "1" : "0");
  if (on) {
    const ids = db()
      .prepare("SELECT id FROM documents WHERE user_id = ? AND deleted_at IS NULL AND storage_choice = 'local' AND (drive_version IS NULL OR drive_version != content_version OR drive_status IS NOT 'synced')")
      .all(user.id) as { id: string }[];
    ids.forEach((r, i) => schedulePush(user.id, r.id, 500 + i * 400));
  } else {
    db().prepare("UPDATE documents SET drive_status = NULL, drive_error = NULL WHERE user_id = ? AND storage_choice = 'local'").run(user.id);
  }
}

/** The Drive copy changed outside the app: replace it with the app's version. */
export async function replaceDriveCopy(user: User, docId: string): Promise<void> {
  const r = row(user.id, docId);
  if (!r) throw new HttpError(404, "not_found", "El documento no existe");
  requireDrive(user.id);
  await pushNow(user, docId, { replaceChanged: true });
  const after = row(user.id, docId)!;
  if (after.drive_status !== "synced") throw new HttpError(502, "copy_failed", after.drive_error ?? "No se pudo copiar a Drive.");
}

/** The Drive copy's content (to keep the version changed outside the app). */
export async function driveCopyContent(user: User, docId: string): Promise<Buffer> {
  const r = row(user.id, docId);
  if (!r?.drive_id) throw new HttpError(404, "not_found", "No hay copia en Drive");
  requireDrive(user.id);
  return driveStorage(user.id).download(r.drive_id);
}

// ---------- keeping the copy's name and place ----------

function later(label: string, work: () => Promise<unknown>) {
  work().catch((e) => console.warn(`[mirror] ${label}:`, e instanceof Error ? e.message : e));
}

/** After a rename, a move, a delete or a restore here, the same in Drive (a copy only; the PC stays the original). */
export function followDocument(user: User, docId: string, change: "rename" | "move" | "trash" | "restore") {
  if (change === "restore") pcRestoreDocument(user, docId);
  else pcFollowDocument(user, docId, change);
  publishSoonIfAny(user.id);
  if (!isLocalFirst() || !grantInfo(user.id, "drive").connected) return;
  const r = db().prepare("SELECT * FROM documents WHERE id = ? AND user_id = ?").get(docId, user.id) as MirrorRow | undefined;
  if (!r?.drive_id || r.storage_choice === "drive") return;
  const drive = driveStorage(user.id);
  if (change === "trash") return later("trash copy", () => drive.trash(r.drive_id!));
  if (change === "restore") return later("restore copy", () => drive.untrash(r.drive_id!));
  if (change === "rename") return later("rename copy", () => drive.rename(r.drive_id!, `${r.title}.${r.ext}`));
  later("move copy", async () => {
    const meta = await drive.getMeta(r.drive_id!);
    const to = await mirrorFolder(user, drive, r.folder_id);
    if (!meta.parents.includes(to)) await drive.move(r.drive_id!, to, meta.parents[0] ?? to);
  });
}

export function followFolder(user: User, folderId: string, change: "rename" | "trash" | "restore", restoredDocs: string[] = []) {
  if (change === "restore") pcRestoreFolder(user, folderId, restoredDocs);
  else pcFollowFolder(user, folderId, change);
  publishSoonIfAny(user.id);
  if (!isLocalFirst() || !grantInfo(user.id, "drive").connected) return;
  const f = db().prepare("SELECT name, drive_id FROM folders WHERE id = ? AND user_id = ?").get(folderId, user.id) as { name: string; drive_id: string | null } | undefined;
  if (!f?.drive_id) return;
  const drive = driveStorage(user.id);
  later(`${change} folder copy`, () => (change === "trash" ? drive.trash(f.drive_id!) : change === "restore" ? drive.untrash(f.drive_id!) : drive.rename(f.drive_id!, f.name)));
}

/** Where a document kept only in Drive is read and saved. */
export function driveOnly(r: { storage_choice: string; drive_id: string | null }): boolean {
  return isLocalFirst() && r.storage_choice === "drive" && !!r.drive_id;
}
