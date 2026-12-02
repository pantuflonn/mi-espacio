import { config } from "../config";
import { connectionTokens, deleteConnection, getConnection, markConnectionError, saveConnection, storeTokens } from "../connections/store";
import { pkcePair, randomId } from "../crypto";
import { db, now } from "../db";
import { consumeState, safeReturnTo } from "../google/oauth";
import { HttpError } from "../http";
import { isRealAccount, type User } from "../session";
import { setUsername, usernameOf } from "../social";
import { getPreference } from "../workspace";
import type { SocialStatusDTO } from "@/shared/types";
import { cloudEnabled, cloudLoginRequired, cloudUrl } from "./config";
import { CLOUD_PROVIDER, SIGN_IN_MESSAGE } from "./gate";
import { APP_NAME } from "@/shared/brand";
import { updateNotice } from "./ping";
import { ensureCloudProfile } from "./profile";
import { CloudError, cloudRequest } from "./request";

/**
 * Entering Miiseik: Supabase's sign-in with Google, in the person's own browser (Google doesn't
 * allow signing in inside apps), with PKCE. The session stays on this PC's server, its tokens
 * encrypted like Discord's (connections table, provider «miiseik»); the page never sees it. The
 * cloud account is linked to the local user by its id (connections.account_id). In the desktop app
 * entering is required (gate.ts); the session is kept until the person closes it.
 */

export { CLOUD_PROVIDER };
const REAUTH = "La sesión de tu cuenta venció. Volvé a entrar con Google desde Ajustes › Cuenta.";
const LOCAL_EMAIL = "local@localhost";

interface AuthUser {
  id: string;
  email?: string | null;
  user_metadata?: Record<string, unknown>;
  app_metadata?: { provider?: string; providers?: string[] };
}

interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user: AuthUser;
}

function requireEnabled() {
  if (!cloudEnabled()) throw new HttpError(404, "cloud_off", "Lo social no está disponible en esta instalación.");
}

/** Where «Entrar con Google» goes: Supabase's sign-in with Google, with the PKCE challenge. */
export function socialStartUrl(user: User, returnTo: string): string {
  requireEnabled();
  const { verifier, challenge } = pkcePair();
  const state = randomId(24);
  db()
    .prepare("INSERT INTO oauth_states (state, kind, code_verifier, user_id, return_to, created_at) VALUES (?, 'social', ?, ?, ?, ?)")
    .run(state, verifier, user.id, safeReturnTo(returnTo), now());
  const params = new URLSearchParams({
    provider: "google",
    redirect_to: `${config.appUrl}/api/social/callback?state=${state}`,
    code_challenge: challenge,
    code_challenge_method: "s256",
  });
  return `${cloudUrl()}/auth/v1/authorize?${params}`;
}

/**
 * Supabase sends the browser back here: the state must be this user's and unused; the code is
 * exchanged with the verifier kept on this PC. Only Google accounts enter (the rule of the
 * social side: everyone has one); then the profile is created from the one here, if missing.
 */
export async function finishSocialLogin(user: User, params: URLSearchParams): Promise<string> {
  requireEnabled();
  const state = params.get("state");
  const pending = state ? consumeState(state) : null;
  if (!pending || pending.kind !== "social" || pending.userId !== user.id) throw new HttpError(400, "bad_state", "La solicitud venció o no es válida. Probá de nuevo.");
  const error = params.get("error");
  const description = params.get("error_description");
  if (error || description) throw new HttpError(400, "denied", error === "access_denied" ? "Cancelaste el ingreso con Google." : `No se pudo entrar: ${description ?? error}`);
  const code = params.get("code");
  if (!code) throw new HttpError(400, "no_code", "No llegó el código para entrar. Probá de nuevo.");
  const s = await cloudRequest<AuthSession>("/auth/v1/token?grant_type=pkce", { method: "POST", body: { auth_code: code, code_verifier: pending.verifier } });
  if (!s?.access_token || !s.refresh_token || !s.user?.id) throw new HttpError(502, "cloud_error", "Lo social no devolvió la sesión. Probá de nuevo.");
  const providers = s.user.app_metadata?.providers ?? (s.user.app_metadata?.provider ? [s.user.app_metadata.provider] : []);
  if (!providers.includes("google")) {
    await cloudRequest("/auth/v1/logout?scope=local", { method: "POST", token: s.access_token, timeoutMs: 5_000 }).catch(() => undefined);
    throw new HttpError(403, "google_only", `A ${APP_NAME} se entra con una cuenta de Google.`);
  }
  const meta = s.user.user_metadata ?? {};
  const avatar = [meta.avatar_url, meta.picture].find((x): x is string => typeof x === "string" && x.startsWith("https://")) ?? null;
  // A PC used until now without an account («Usuario local»): from now on it is this Google account's.
  if (!isRealAccount(user) && s.user.email) adoptEmail(user, s.user.email);
  saveConnection(user.id, CLOUD_PROVIDER, {
    accountId: s.user.id,
    accountName: (s.user.email ?? "").toLowerCase(),
    avatarUrl: avatar,
    tokens: { access: s.access_token, refresh: s.refresh_token, expiresIn: s.expires_in },
  });
  try {
    alignUsername(user, await ensureCloudProfile(user, s.access_token, s.user.id));
  } catch (e) {
    // Without a profile there is nothing to do there: undone, so trying again starts clean.
    deleteConnection(user.id, CLOUD_PROVIDER);
    throw e;
  }
  return pending.returnTo;
}

/** The local account takes the Google account's email (unless another account here already has it). */
function adoptEmail(user: User, raw: string) {
  const email = raw.toLowerCase();
  if (db().prepare("SELECT 1 FROM users WHERE email = ? AND id != ?").get(email, user.id)) return;
  db().prepare("UPDATE users SET email = ?, last_login_at = ? WHERE id = ? AND email = ?").run(email, now(), user.id, LOCAL_EMAIL);
}

/** The @username is the cloud's (unique among everyone): the one on this PC follows it. */
function alignUsername(user: User, cloudName: string) {
  if (usernameOf(user) === cloudName) return;
  try {
    setUsername(user, cloudName);
  } catch {
    /* taken by another account of this PC: each keeps its own here */
  }
}

/** Whether the person entered (the session may still need renewing). */
export function cloudConnected(user: Pick<User, "id">): boolean {
  return cloudEnabled() && !!getConnection(user.id, CLOUD_PROVIDER);
}

const refreshing = new Map<string, Promise<{ token: string; uid: string }>>();

/**
 * A valid token of the person's cloud session, renewed when it is about to expire (Supabase
 * rotates the refresh token: one renewal at a time per person, so it is never reused).
 */
export async function cloudSession(user: User): Promise<{ token: string; uid: string }> {
  requireEnabled();
  const c = getConnection(user.id, CLOUD_PROVIDER);
  if (!c) throw new HttpError(401, "cloud_signed_out", SIGN_IN_MESSAGE);
  const t = connectionTokens(user.id, CLOUD_PROVIDER);
  if (t?.access && t.expiresAt - Date.now() > 60_000) return { token: t.access, uid: c.accountId };
  const running = refreshing.get(user.id);
  if (running) return running;
  const job = (async () => {
    if (!t?.refresh) {
      markConnectionError(user.id, CLOUD_PROVIDER, REAUTH);
      throw new HttpError(401, "cloud_reauth", REAUTH);
    }
    try {
      const s = await cloudRequest<AuthSession>("/auth/v1/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: t.refresh } });
      storeTokens(user.id, CLOUD_PROVIDER, { access: s.access_token, refresh: s.refresh_token, expiresIn: s.expires_in });
      return { token: s.access_token, uid: c.accountId };
    } catch (e) {
      if (e instanceof CloudError && (e.status === 400 || e.status === 401)) {
        markConnectionError(user.id, CLOUD_PROVIDER, REAUTH);
        throw new HttpError(401, "cloud_reauth", REAUTH);
      }
      throw e;
    }
  })();
  refreshing.set(user.id, job);
  try {
    return await job;
  } finally {
    refreshing.delete(user.id);
  }
}

/** Leaves the social side on this PC: forgets the session here and closes it in Supabase. */
export async function socialLogout(user: User): Promise<void> {
  let access: string | null = null;
  try {
    access = connectionTokens(user.id, CLOUD_PROVIDER)?.access ?? null;
  } catch {
    /* unreadable: forgotten anyway */
  }
  deleteConnection(user.id, CLOUD_PROVIDER);
  db().prepare("DELETE FROM preferences WHERE user_id = ? AND key LIKE 'cloud.%'").run(user.id);
  if (access) await cloudRequest("/auth/v1/logout?scope=local", { method: "POST", token: access, timeoutMs: 5_000 }).catch(() => undefined);
}

export function socialStatus(user: User): SocialStatusDTO {
  const update = updateNotice();
  if (!cloudEnabled()) return { enabled: false, required: false, connected: false, email: null, username: null, avatarUrl: null, error: null, update };
  const c = getConnection(user.id, CLOUD_PROVIDER);
  return {
    enabled: true,
    required: cloudLoginRequired(),
    connected: !!c,
    email: c?.accountName || null,
    username: c ? getPreference(user, "cloud.username") : null,
    avatarUrl: c?.avatarUrl ?? null,
    error: c?.error ?? null,
    update,
  };
}
