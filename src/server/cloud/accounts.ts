import { loginMode } from "../config";
import { db } from "../db";
import { isDesktop } from "../escritorio";
import { HttpError } from "../http";
import { profileOf } from "../profile";
import { isRealAccount, setActiveUser, type User } from "../session";
import type { AccountChoiceDTO } from "@/shared/types";
import { cloudEnabled } from "./config";
import { CLOUD_PROVIDER } from "./gate";

/**
 * Cambiar de cuenta (desktop app): a PC can have several Google accounts, each with its own
 * documents, profile and session (like the profiles of a browser). The one chosen last is the one
 * in use (session.ts › localUser). Switching to an account that keeps its session asks nothing;
 * one whose session was closed goes through «Entrar con Google» again. Entering with a Google
 * account that isn't on this PC yet adds it (cloud/session.ts › accountFor).
 */

export function accountsEnabled(): boolean {
  return isDesktop() && loginMode() === "none" && cloudEnabled();
}

interface Row {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  last_login_at: number | null;
  avatar_url: string | null;
  account_name: string | null;
  error: string | null;
  has_session: number;
}

/** The accounts of this PC (the one in use first), for the entrance and «Cambiar de cuenta». */
export function listAccounts(current: User): AccountChoiceDTO[] {
  if (!accountsEnabled()) return [];
  const rows = db()
    .prepare(
      `SELECT u.id, u.email, u.name, u.picture, u.last_login_at, c.avatar_url, c.account_name, c.error, (c.user_id IS NOT NULL) AS has_session
       FROM users u LEFT JOIN connections c ON c.user_id = u.id AND c.provider = ?
       ORDER BY u.created_at`,
    )
    .all(CLOUD_PROVIDER) as unknown as Row[];
  return rows
    .filter((r) => isRealAccount(r))
    .map((r) => {
      const user: User = { id: r.id, email: r.email, name: r.name, picture: r.picture };
      const avatar = r.avatar_url && r.avatar_url.startsWith("https://lh3.googleusercontent.com/") ? r.avatar_url : null;
      return {
        id: r.id,
        name: profileOf(user).displayName,
        email: r.account_name || r.email,
        avatarUrl: avatar,
        current: r.id === current.id,
        signedIn: !!r.has_session && !r.error,
      };
    })
    .sort((a, b) => Number(b.current) - Number(a.current));
}

/** Uses another account of this PC from now on (its own documents, profile and session). */
export function switchAccount(current: User, rawId: unknown): AccountChoiceDTO[] {
  if (!accountsEnabled()) throw new HttpError(404, "not_available", "Cambiar de cuenta es de la app de escritorio.");
  if (typeof rawId !== "string") throw new HttpError(400, "bad_request", "Falta la cuenta");
  const target = db().prepare("SELECT id, email FROM users WHERE id = ?").get(rawId) as { id: string; email: string } | undefined;
  if (!target || !isRealAccount(target)) throw new HttpError(404, "not_found", "Esa cuenta no está en esta PC");
  setActiveUser(target.id);
  return listAccounts({ ...current, id: target.id });
}

/** When the last «Entrar con Google» finished here (the entrance waits for it to change). */
export function lastSignIn(): number {
  const row = db().prepare("SELECT value FROM app_settings WHERE key = 'desktop.last_signin'").get() as { value: string } | undefined;
  return Number(row?.value) || 0;
}
