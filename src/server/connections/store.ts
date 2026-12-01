import { decryptSecret, encryptSecret, randomId } from "../crypto";
import { db, now } from "../db";
import { HttpError } from "../http";
import { APP_NAME } from "@/shared/brand";

/**
 * Stored links to external services other than Google (Discord, Steam…): one row per user and
 * service, with the account it is linked to and, when the service gives one, its token —
 * encrypted (AES-256-GCM) and never sent to the browser.
 */

export interface StoredConnection {
  provider: string;
  accountId: string;
  accountName: string;
  accountUrl: string | null;
  avatarUrl: string | null;
  scope: string;
  error: string | null;
  connectedAt: number;
  updatedAt: number;
  hasTokens: boolean;
}

interface Row {
  provider: string;
  account_id: string;
  account_name: string;
  account_url: string | null;
  avatar_url: string | null;
  scope: string;
  access_token_enc: string | null;
  refresh_token_enc: string | null;
  access_expires_at: number;
  error: string | null;
  connected_at: number;
  updated_at: number;
}

function toStored(r: Row): StoredConnection {
  return {
    provider: r.provider,
    accountId: r.account_id,
    accountName: r.account_name,
    accountUrl: r.account_url,
    avatarUrl: r.avatar_url,
    scope: r.scope,
    error: r.error,
    connectedAt: r.connected_at,
    updatedAt: r.updated_at,
    hasTokens: !!r.access_token_enc || !!r.refresh_token_enc,
  };
}

export function getConnection(userId: string, provider: string): StoredConnection | null {
  const row = db().prepare("SELECT * FROM connections WHERE user_id = ? AND provider = ?").get(userId, provider) as Row | undefined;
  return row ? toStored(row) : null;
}

export interface ConnectionInput {
  accountId: string;
  accountName: string;
  accountUrl?: string | null;
  avatarUrl?: string | null;
  scope?: string;
  tokens?: { access: string; refresh?: string | null; expiresIn?: number } | null;
}

/**
 * Links the service account to the user. One account of a service belongs to one user here: a
 * Discord or Steam account already linked to someone else is refused (profiles show these).
 */
export function saveConnection(userId: string, provider: string, input: ConnectionInput) {
  const other = db().prepare("SELECT user_id FROM connections WHERE provider = ? AND account_id = ? AND user_id != ?").get(provider, input.accountId, userId);
  if (other) throw new HttpError(409, "account_taken", `Esa cuenta ya está vinculada a otro usuario de ${APP_NAME}.`);
  const t = now();
  const existing = db().prepare("SELECT connected_at, refresh_token_enc FROM connections WHERE user_id = ? AND provider = ?").get(userId, provider) as
    | { connected_at: number; refresh_token_enc: string | null }
    | undefined;
  const access = input.tokens ? encryptSecret(input.tokens.access) : null;
  const refresh = input.tokens?.refresh ? encryptSecret(input.tokens.refresh) : input.tokens ? (existing?.refresh_token_enc ?? null) : null;
  const expires = input.tokens?.expiresIn ? t + input.tokens.expiresIn * 1000 : 0;
  db()
    .prepare(
      `INSERT INTO connections (user_id, provider, account_id, account_name, account_url, avatar_url, scope, access_token_enc, refresh_token_enc, access_expires_at, error, connected_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT (user_id, provider) DO UPDATE SET account_id = excluded.account_id, account_name = excluded.account_name,
         account_url = excluded.account_url, avatar_url = excluded.avatar_url, scope = excluded.scope,
         access_token_enc = excluded.access_token_enc, refresh_token_enc = excluded.refresh_token_enc,
         access_expires_at = excluded.access_expires_at, error = NULL, updated_at = excluded.updated_at`,
    )
    .run(userId, provider, input.accountId, input.accountName.slice(0, 120), input.accountUrl ?? null, input.avatarUrl ?? null, input.scope ?? "", access, refresh, expires, existing?.connected_at ?? t, t);
}

/** Updates what is shown about the account (name, photo) without touching tokens. */
export function updateAccount(userId: string, provider: string, fields: { accountName: string; accountUrl: string | null; avatarUrl: string | null }) {
  db()
    .prepare("UPDATE connections SET account_name = ?, account_url = ?, avatar_url = ?, error = NULL, updated_at = ? WHERE user_id = ? AND provider = ?")
    .run(fields.accountName.slice(0, 120), fields.accountUrl, fields.avatarUrl, now(), userId, provider);
}

export function markConnectionError(userId: string, provider: string, message: string) {
  db().prepare("UPDATE connections SET error = ?, updated_at = ? WHERE user_id = ? AND provider = ?").run(message.slice(0, 300), now(), userId, provider);
}

export function connectionTokens(userId: string, provider: string): { access: string | null; refresh: string | null; expiresAt: number } | null {
  const row = db().prepare("SELECT access_token_enc, refresh_token_enc, access_expires_at FROM connections WHERE user_id = ? AND provider = ?").get(userId, provider) as
    | Pick<Row, "access_token_enc" | "refresh_token_enc" | "access_expires_at">
    | undefined;
  if (!row) return null;
  return {
    access: row.access_token_enc ? decryptSecret(row.access_token_enc) : null,
    refresh: row.refresh_token_enc ? decryptSecret(row.refresh_token_enc) : null,
    expiresAt: row.access_expires_at,
  };
}

export function storeTokens(userId: string, provider: string, tokens: { access: string; refresh?: string | null; expiresIn?: number }) {
  const sets = ["access_token_enc = ?", "access_expires_at = ?", "updated_at = ?"];
  const args: (string | number | null)[] = [encryptSecret(tokens.access), tokens.expiresIn ? now() + tokens.expiresIn * 1000 : 0, now()];
  if (tokens.refresh) {
    sets.push("refresh_token_enc = ?");
    args.push(encryptSecret(tokens.refresh));
  }
  db().prepare(`UPDATE connections SET ${sets.join(", ")} WHERE user_id = ? AND provider = ?`).run(...args, userId, provider);
}

export function deleteConnection(userId: string, provider: string) {
  db().prepare("DELETE FROM connections WHERE user_id = ? AND provider = ?").run(userId, provider);
}

/** A one-time state for a service's consent screen (CSRF), tied to the user who started it. */
export function newState(kind: string, userId: string, returnTo: string): string {
  const state = randomId(24);
  db()
    .prepare("INSERT INTO oauth_states (state, kind, code_verifier, user_id, return_to, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(state, kind, randomId(16), userId, returnTo, now());
  return state;
}

export function showOnProfile(userId: string, provider: string): boolean {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(userId, `profile.show.${provider}`) as { value: string } | undefined;
  return row?.value !== "0";
}
