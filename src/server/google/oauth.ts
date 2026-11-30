import { config } from "../config";
import { db, now } from "../db";
import { decryptSecret, encryptSecret, pkcePair, randomId } from "../crypto";
import { HttpError } from "../http";

/**
 * Google OAuth 2.0 / OpenID Connect (authorization code + PKCE) with tokens kept only on the
 * server, encrypted. Three independent consents:
 * - `login`: who you are (openid email profile). Google verifies the person; the app gets their
 *   id, email, name and photo and keeps no token: signing in gives no access to Drive or Gmail.
 * - `drive`: `drive.file`, the narrowest Drive scope: the app sees only the files it created or
 *   that were opened with it, nothing else in the user's Drive. Connected from Conexiones.
 * - `gmail`: `gmail.send` only (send mail; it can't read the mailbox).
 * Drive and Gmail are stored apart, so each can be connected and disconnected on its own.
 */

export type GrantKind = "drive" | "gmail";
export type ConsentKind = "login" | GrantKind;

export const SCOPES: Record<ConsentKind, string[]> = {
  login: ["openid", "email", "profile"],
  drive: ["openid", "email", "https://www.googleapis.com/auth/drive.file"],
  gmail: ["openid", "email", "https://www.googleapis.com/auth/gmail.send"],
};

const REQUIRED_SCOPE: Record<GrantKind, string> = {
  drive: "https://www.googleapis.com/auth/drive.file",
  gmail: "https://www.googleapis.com/auth/gmail.send",
};

const TOKEN_URL = () => process.env.GOOGLE_OAUTH_TOKEN_URL ?? "https://oauth2.googleapis.com/token";

export function redirectUri(): string {
  return `${config.appUrl}/api/auth/google/callback`;
}

export function authorizationUrl(kind: ConsentKind, userId: string | null, loginHint?: string, returnTo?: string): string {
  const state = randomId(24);
  const nonce = randomId(24);
  const { verifier, challenge } = pkcePair();
  db()
    .prepare("INSERT INTO oauth_states (state, kind, code_verifier, user_id, return_to, created_at, nonce) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(state, kind, verifier, userId, safeReturnTo(returnTo), now(), nonce);
  const params = new URLSearchParams({
    client_id: config.googleClientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPES[kind].join(" "),
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    include_granted_scopes: "false",
  });
  if (kind === "login") {
    params.set("prompt", "select_account");
  } else {
    // A refresh token, so the app keeps working with Drive/Gmail without asking again.
    params.set("access_type", "offline");
    params.set("prompt", "consent");
  }
  if (loginHint) params.set("login_hint", loginHint);
  return `${process.env.GOOGLE_AUTH_URL ?? "https://accounts.google.com/o/oauth2/v2/auth"}?${params}`;
}

/** Only local paths: never redirect to another site after signing in. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return "/";
  return value;
}

export interface OAuthState {
  kind: string;
  verifier: string;
  userId: string | null;
  returnTo: string;
  nonce: string | null;
}

/** Takes (and deletes) a pending state: each one works once, for ten minutes. */
export function consumeState(state: string): OAuthState | null {
  const row = db().prepare("SELECT * FROM oauth_states WHERE state = ?").get(state) as
    | { kind: string; code_verifier: string; user_id: string | null; return_to: string | null; created_at: number; nonce: string | null }
    | undefined;
  db().prepare("DELETE FROM oauth_states WHERE state = ?").run(state);
  if (!row || now() - row.created_at > 10 * 60 * 1000) return null;
  return { kind: row.kind, verifier: row.code_verifier, userId: row.user_id, returnTo: row.return_to ?? "/", nonce: row.nonce };
}

/**
 * The identity in Google's ID token. The token comes straight from Google's token endpoint over
 * HTTPS (not through the browser), so, as OpenID Connect allows, its issuer is trusted from TLS;
 * the audience, expiry, nonce and verified email are still checked here.
 */
export function identityFromIdToken(idToken: string | undefined, expectedNonce: string | null): { subject: string; email: string; emailVerified: boolean; name: string | null; picture: string | null } {
  const parts = idToken?.split(".") ?? [];
  if (parts.length < 2) throw new HttpError(400, "oauth_id_token", "Google no devolvió la identidad (id_token)");
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "oauth_id_token", "La identidad que devolvió Google no se pudo leer");
  }
  const issuers = (process.env.GOOGLE_ISSUER ?? "https://accounts.google.com,accounts.google.com").split(",");
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!issuers.includes(String(claims.iss))) throw new HttpError(400, "oauth_id_token", "La identidad no fue emitida por Google");
  if (!aud.includes(config.googleClientId)) throw new HttpError(400, "oauth_id_token", "La identidad es para otra aplicación");
  if (typeof claims.exp !== "number" || claims.exp * 1000 < now() - 60_000) throw new HttpError(400, "oauth_id_token", "La identidad de Google venció; probá de nuevo");
  if (expectedNonce && claims.nonce !== expectedNonce) throw new HttpError(400, "oauth_id_token", "La identidad no corresponde a este inicio de sesión");
  if (typeof claims.sub !== "string" || !claims.sub) throw new HttpError(400, "oauth_id_token", "La identidad no trae un identificador");
  return {
    subject: claims.sub,
    email: typeof claims.email === "string" ? claims.email : "",
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    name: typeof claims.name === "string" ? claims.name : null,
    picture: typeof claims.picture === "string" ? claims.picture : null,
  };
}

interface TokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope: string;
  token_type: string;
  id_token?: string;
  error?: string;
  error_description?: string;
}

export async function exchangeCode(code: string, verifier: string): Promise<TokenResponse> {
  const res = await fetch(TOKEN_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      code_verifier: verifier,
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      redirect_uri: redirectUri(),
      grant_type: "authorization_code",
    }),
  });
  const data = (await res.json()) as TokenResponse;
  if (!res.ok || !data.access_token) throw new HttpError(400, "oauth_exchange", `Google rechazó el inicio de sesión (${data.error ?? res.status})`);
  return data;
}

export interface GoogleProfile {
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

export async function fetchProfile(accessToken: string): Promise<GoogleProfile> {
  const res = await fetch(process.env.GOOGLE_USERINFO_URL ?? "https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new HttpError(502, "oauth_profile", "No se pudo leer el perfil de Google");
  return (await res.json()) as GoogleProfile;
}

export function hasRequiredScope(kind: GrantKind, scope: string): boolean {
  return scope.split(/\s+/).includes(REQUIRED_SCOPE[kind]);
}

export function storeGrant(userId: string, kind: GrantKind, tokens: TokenResponse, account: string) {
  const existing = db().prepare("SELECT refresh_token_enc FROM google_grants WHERE user_id = ? AND kind = ?").get(userId, kind) as
    | { refresh_token_enc: string | null }
    | undefined;
  const refresh = tokens.refresh_token ? encryptSecret(tokens.refresh_token) : (existing?.refresh_token_enc ?? null);
  db()
    .prepare(
      `INSERT INTO google_grants (user_id, kind, refresh_token_enc, access_token_enc, access_expires_at, scope, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, kind) DO UPDATE SET refresh_token_enc = excluded.refresh_token_enc,
         access_token_enc = excluded.access_token_enc, access_expires_at = excluded.access_expires_at,
         scope = excluded.scope, updated_at = excluded.updated_at`,
    )
    .run(userId, kind, refresh, encryptSecret(tokens.access_token), now() + tokens.expires_in * 1000, tokens.scope, now());
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)").run(userId, `grant.${kind}.account`, account);
  db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = ?").run(userId, `grant.${kind}.error`);
}

export function grantInfo(userId: string, kind: GrantKind): { connected: boolean; account: string | null } {
  const row = db().prepare("SELECT refresh_token_enc FROM google_grants WHERE user_id = ? AND kind = ?").get(userId, kind) as
    | { refresh_token_enc: string | null }
    | undefined;
  const account = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(userId, `grant.${kind}.account`) as
    | { value: string }
    | undefined;
  return { connected: !!row?.refresh_token_enc, account: account?.value ?? null };
}

/**
 * Forgets a grant here. With `revokeAtGoogle`, also asks Google to revoke it; Google then removes
 * every permission this app has (Drive too), so disconnecting only Gmail never does that.
 */
export async function revokeGrant(userId: string, kind: GrantKind, revokeAtGoogle = false) {
  const row = db().prepare("SELECT refresh_token_enc FROM google_grants WHERE user_id = ? AND kind = ?").get(userId, kind) as
    | { refresh_token_enc: string | null }
    | undefined;
  db().prepare("DELETE FROM google_grants WHERE user_id = ? AND kind = ?").run(userId, kind);
  if (revokeAtGoogle && row?.refresh_token_enc) {
    try {
      const token = decryptSecret(row.refresh_token_enc);
      await fetch(process.env.GOOGLE_REVOKE_URL ?? "https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token }),
      });
    } catch (e) {
      console.warn("[oauth] revoke failed", e);
    }
  }
}

const refreshing = new Map<string, Promise<string>>();

/** A valid access token for the grant, refreshed when it is about to expire (or when `force`d after a 401). */
export async function accessToken(userId: string, kind: GrantKind, force = false): Promise<string> {
  const row = db().prepare("SELECT * FROM google_grants WHERE user_id = ? AND kind = ?").get(userId, kind) as
    | { refresh_token_enc: string | null; access_token_enc: string | null; access_expires_at: number }
    | undefined;
  if (!row) {
    throw new HttpError(401, kind === "drive" ? "google_reauth" : "gmail_not_connected", kind === "drive" ? "Volvé a conectar tu cuenta de Google" : "Gmail no está conectado");
  }
  if (!force && row.access_token_enc && row.access_expires_at - now() > 60_000) return decryptSecret(row.access_token_enc);
  const key = `${userId}:${kind}`;
  const pending = refreshing.get(key);
  if (pending) return pending;
  const p = refresh(userId, kind, row.refresh_token_enc).finally(() => refreshing.delete(key));
  refreshing.set(key, p);
  return p;
}

async function refresh(userId: string, kind: GrantKind, refreshEnc: string | null): Promise<string> {
  if (!refreshEnc) throw new HttpError(401, "google_reauth", "Volvé a conectar tu cuenta de Google");
  const res = await fetch(TOKEN_URL(), {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: config.googleClientId,
      client_secret: config.googleClientSecret,
      refresh_token: decryptSecret(refreshEnc),
      grant_type: "refresh_token",
    }),
  }).catch(() => null);
  if (!res) throw new HttpError(503, "google_unreachable", "No se pudo contactar a Google. Reintentando…");
  const data = (await res.json().catch(() => ({}))) as Partial<TokenResponse>;
  if (!res.ok || !data.access_token) {
    if (data.error === "invalid_grant") {
      db().prepare("DELETE FROM google_grants WHERE user_id = ? AND kind = ?").run(userId, kind);
      db()
        .prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)")
        .run(userId, `grant.${kind}.error`, "Google retiró el permiso (se revocó o venció): volvé a conectar.");
      throw new HttpError(401, kind === "drive" ? "google_reauth" : "gmail_not_connected", "Google revocó el acceso: volvé a conectar la cuenta");
    }
    throw new HttpError(503, "google_unreachable", "Google no respondió al renovar el acceso. Reintentando…");
  }
  db()
    .prepare("UPDATE google_grants SET access_token_enc = ?, access_expires_at = ?, updated_at = ? WHERE user_id = ? AND kind = ?")
    .run(encryptSecret(data.access_token), now() + (data.expires_in ?? 3600) * 1000, now(), userId, kind);
  return data.access_token;
}

/**
 * Withdraws every permission this app has in the user's Google account (Drive and Gmail): asks
 * Google to revoke each token and forgets them here. Signing in keeps working (it holds no token).
 */
export async function revokeAllGoogle(userId: string) {
  for (const kind of ["drive", "gmail"] as const) await revokeGrant(userId, kind, true);
}
