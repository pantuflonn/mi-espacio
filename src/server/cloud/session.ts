import { config } from "../config";
import { connectionTokens, deleteConnection, getConnection, markConnectionError, saveConnection, storeTokens } from "../connections/store";
import { pkcePair, randomId } from "../crypto";
import { db, now } from "../db";
import { consumeState, safeReturnTo } from "../google/oauth";
import { HttpError } from "../http";
import { removePin } from "../pin";
import { PIN_RESET_RETURN } from "../pin-reset";
import { isRealAccount, plainUser, setActiveUser, upsertUser, type User } from "../session";
import { isDesktop } from "../escritorio";
import { forgetGuestMark, isGuestUser, moveGuestInto } from "../modo-local";
import { giveOwnStore } from "../storage";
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
  const googleName = [meta.full_name, meta.name].find((x): x is string => typeof x === "string" && !!x.trim())?.trim() ?? "";
  const wasGuest = isGuestUser(user);
  // Which account of this PC this Google account is: the same one as before, the one in use, or a new one.
  const target = accountFor(user, s.user.id, s.user.email ?? null, googleName);
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)").run(target.id, LINKED, s.user.id);
  saveConnection(target.id, CLOUD_PROVIDER, {
    accountId: s.user.id,
    accountName: (s.user.email ?? "").toLowerCase(),
    avatarUrl: avatar,
    tokens: { access: s.access_token, refresh: s.refresh_token, expiresIn: s.expires_in },
  });
  try {
    alignUsername(target, await ensureCloudProfile(target, s.access_token, s.user.id));
  } catch (e) {
    // Without a profile there is nothing to do there: undone, so trying again starts clean.
    deleteConnection(target.id, CLOUD_PROVIDER);
    throw e;
  }
  // Modo local → a Google account: what was written there goes to the account. If the account is
  // the Usuario local itself (accountFor adopted it), nothing to move; else it is copied in.
  if (wasGuest) {
    if (target.id === user.id) forgetGuestMark(user.id);
    else {
      try {
        const moved = await moveGuestInto(user, target);
        if (moved.folders || moved.documents || moved.failed) console.log(`[modo local] a la cuenta: ${moved.folders} carpetas, ${moved.documents} documentos, ${moved.failed} sin copiar`);
      } catch (e) {
        console.log(`[modo local] no se pudo pasar a la cuenta: ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  // «¿Olvidaste tu PIN?» on the lock screen: entering with this same account's Google account removes it.
  if (pending.returnTo === PIN_RESET_RETURN && target.id === pending.userId) removePin(target.id);
  if (isDesktop()) setActiveUser(target.id);
  db().prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('desktop.last_signin', ?)").run(String(Date.now()));
  return pending.returnTo;
}

/**
 * The account of this PC a Google account enters: the one already linked to it, the one with its
 * email (it closed its session before), the PC's «Usuario local» (a PC used until now without an
 * account: from now on it is this Google account's, documents included), or a new account with its
 * own documents (Cambiar de cuenta › another Google account). Never someone else's account.
 */
function accountFor(current: User, cloudId: string, rawEmail: string | null, name: string): User {
  const pick = (sql: string, ...args: string[]) => {
    const r = db().prepare(sql).get(...args) as User | undefined;
    return r ? plainUser(r) : null;
  };
  const linked =
    pick("SELECT u.id, u.email, u.name, u.picture FROM connections c JOIN users u ON u.id = c.user_id WHERE c.provider = ? AND c.account_id = ?", CLOUD_PROVIDER, cloudId) ??
    pick(`SELECT u.id, u.email, u.name, u.picture FROM preferences p JOIN users u ON u.id = p.user_id WHERE p.key = '${LINKED}' AND p.value = ?`, cloudId);
  if (linked) return linked;
  const email = (rawEmail ?? "").toLowerCase();
  if (email) {
    const same = pick("SELECT id, email, name, picture FROM users WHERE email = ?", email);
    if (same && !linkedCloudId(same.id)) return same;
  }
  // The account in use, if it never entered with any Google account: it is this one's (a «Usuario
  // local» takes its email; one from the old Google sign-in keeps its own).
  if (!getConnection(current.id, CLOUD_PROVIDER) && !linkedCloudId(current.id)) {
    if (!isRealAccount(current) && email) adoptEmail(current, email);
    return pick("SELECT id, email, name, picture FROM users WHERE id = ?", current.id) ?? current;
  }
  // Outside the desktop app (lo social, optional, from Ajustes) the account in use links to it, as always.
  if (!isDesktop()) return current;
  if (!email) throw new HttpError(400, "no_email", "Esa cuenta de Google no tiene correo.");
  const created = upsertUser(email, name || email.split("@")[0], null);
  giveOwnStore(created.id);
  return created;
}

/** The Google account (its cloud id) an account of this PC entered with; kept after closing the session. */
const LINKED = "linked.cloudId";

function linkedCloudId(userId: string): string | null {
  const c = getConnection(userId, CLOUD_PROVIDER);
  if (c) return c.accountId;
  const r = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(userId, LINKED) as { value: string } | undefined;
  return r?.value ?? null;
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
  // Which Google account this was stays known: entering with it again comes back to these documents.
  const c = getConnection(user.id, CLOUD_PROVIDER);
  if (c) db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)").run(user.id, LINKED, c.accountId);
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
