import { config, loginMode } from "./config";
import { db, now, transaction } from "./db";
import { randomId, sha256 } from "./crypto";
import { HttpError } from "./http";
import { APP_NAME } from "@/shared/brand";

export const SESSION_COOKIE = config.secureCookies ? "__Host-ws_session" : "ws_session";

export interface User {
  id: string;
  email: string;
  name: string;
  picture: string | null;
}

const DAY = 24 * 60 * 60 * 1000;

export function createSession(userId: string, userAgent: string | null): { token: string; expiresAt: number } {
  const token = randomId(32);
  const t = now();
  const expiresAt = t + config.sessionDays * DAY;
  db()
    .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)")
    .run(sha256(token), userId, t, expiresAt, t, userAgent?.slice(0, 300) ?? null);
  return { token, expiresAt };
}

/** The user behind a session token, or null. Sessions slide: each day of use extends them. */
export function userForSession(token: string | undefined | null): User | null {
  if (!token) return null;
  const hash = sha256(token);
  const row = db()
    .prepare(
      `SELECT s.expires_at, s.last_seen_at, u.id, u.email, u.name, u.picture, u.suspended_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
    )
    .get(hash) as { expires_at: number; last_seen_at: number; id: string; email: string; name: string; picture: string | null; suspended_at: number | null } | undefined;
  if (!row) return null;
  const t = now();
  if (row.expires_at < t || row.suspended_at) {
    db().prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash);
    return null;
  }
  if (!isEmailAllowed(row.email)) return null;
  if (t - row.last_seen_at > DAY) {
    db().prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?").run(t, t + config.sessionDays * DAY, hash);
  }
  return { id: row.id, email: row.email, name: row.name, picture: row.picture };
}

export function destroySession(token: string | undefined | null) {
  if (token) db().prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha256(token));
}

export function destroyAllSessions(userId: string) {
  db().prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

/** The first account that signed in here: it owns and administers the app (unless ADMIN_EMAILS says otherwise). */
export function ownerEmail(): string | null {
  const owner = db().prepare("SELECT value FROM app_settings WHERE key = 'owner_email'").get() as { value: string } | undefined;
  return owner?.value ?? null;
}

/**
 * Whether new accounts can be created. The administrator switches it in Ajustes › Administración;
 * until then, OPEN_SIGNUP=1 in the settings file opens it.
 */
export function signupOpen(): boolean {
  const row = db().prepare("SELECT value FROM app_settings WHERE key = 'signup_open'").get() as { value: string } | undefined;
  return row ? row.value === "1" : config.openSignup;
}

export function setSignupOpen(open: boolean) {
  db().prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('signup_open', ?)").run(open ? "1" : "0");
}

function hasAccount(email: string): boolean {
  return !!db().prepare("SELECT 1 FROM users WHERE email = ?").get(email);
}

/**
 * Who may use this app. With ALLOWED_EMAILS set, only those addresses, always. Otherwise: the
 * first Google account that signs in becomes the owner (and administrator); accounts that already
 * exist keep coming in; and a new account is created only while sign-up is open (`signupOpen`).
 */
export function isEmailAllowed(email: string): boolean {
  const e = email.toLowerCase();
  if (e === LOCAL_EMAIL && config.storageMode === "local") return true;
  if (config.allowedEmails.length > 0) return config.allowedEmails.includes(e);
  const owner = ownerEmail();
  if (!owner || owner === e) return true;
  return signupOpen() || hasAccount(e);
}

export function claimOwnerIfUnset(email: string) {
  db().prepare("INSERT OR IGNORE INTO app_settings (key, value) VALUES ('owner_email', ?)").run(email.toLowerCase());
}

/**
 * The administrator: the only account that changes how the app works (services' keys, sign-up,
 * moderation). ADMIN_EMAILS if set; else the owner. In local mode without accounts, the one person
 * using this PC.
 */
export function isAdmin(user: Pick<User, "email">): boolean {
  if (loginMode() === "none") return true;
  const e = user.email.toLowerCase();
  if (config.adminEmails.length > 0) return config.adminEmails.includes(e);
  return ownerEmail() === e;
}

export function upsertUser(email: string, name: string, picture: string | null): User {
  const existing = db().prepare("SELECT id FROM users WHERE email = ?").get(email.toLowerCase()) as { id: string } | undefined;
  if (existing) {
    db().prepare("UPDATE users SET name = ?, picture = ? WHERE id = ?").run(name, picture, existing.id);
    return { id: existing.id, email: email.toLowerCase(), name, picture };
  }
  const id = randomId(12);
  db().prepare("INSERT INTO users (id, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?)").run(id, email.toLowerCase(), name, picture, now());
  return { id, email: email.toLowerCase(), name, picture };
}

const LOCAL_EMAIL = "local@localhost";

/**
 * Local mode without accounts: the one person using this PC. When accounts were used before and
 * then turned off (the desktop app opens directly), the PC's only account is that person: their
 * documents stay theirs instead of starting over as an empty "Usuario local".
 */
export function localUser(): User {
  // The desktop app can have several accounts (Cambiar de cuenta): the one chosen last is in use.
  const active = activeUserId();
  if (active) {
    const chosen = db().prepare("SELECT id, email, name, picture FROM users WHERE id = ?").get(active) as User | undefined;
    if (chosen) return plainUser(chosen);
  }
  const row = db().prepare("SELECT id, email, name, picture FROM users WHERE email = ?").get(LOCAL_EMAIL) as User | undefined;
  if (row) return plainUser(row);
  const accounts = db().prepare("SELECT id, email, name, picture FROM users LIMIT 2").all() as unknown as User[];
  if (accounts.length === 1) return plainUser(accounts[0]);
  return upsertUser(LOCAL_EMAIL, "Usuario local", null);
}

const ACTIVE_USER = "desktop.active_user";

/** The account in use in the desktop app, when this PC has more than one (null: the only one). */
export function activeUserId(): string | null {
  const row = db().prepare("SELECT value FROM app_settings WHERE key = ?").get(ACTIVE_USER) as { value: string } | undefined;
  return row?.value || null;
}

export function setActiveUser(id: string) {
  db().prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)").run(ACTIVE_USER, id);
}

/**
 * A person's own account (made by signing in with Google), as opposed to the "Usuario local" of
 * local mode without accounts. The desktop app opens directly with the PC's account: it is still
 * that person's account, with their email, profile and people.
 */
export function isRealAccount(user: Pick<User, "email">): boolean {
  return user.email.toLowerCase() !== LOCAL_EMAIL;
}

/** A plain object (database rows have no prototype, and pages can't receive those). */
export function plainUser(r: User): User {
  return { id: r.id, email: r.email, name: r.name, picture: r.picture ?? null };
}

export interface IdentityClaims {
  /** The provider's stable id for the person (OpenID Connect `sub`): emails can change. */
  subject: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
  picture: string | null;
}

/**
 * Signs a person in with an identity the provider (Google) verified, creating their account the
 * first time. In local mode, the first account to sign in takes over the documents already kept
 * on this PC (they were the local user's), so nothing is lost when accounts are turned on.
 */
export function signInWithIdentity(provider: "google", claims: IdentityClaims): User {
  const email = claims.email.toLowerCase();
  if (!email || !claims.emailVerified) throw new HttpError(403, "unverified", "La cuenta no tiene un correo verificado.");
  // Someone who already has an account here keeps coming in even if their Google email changed
  // (unless an allow-list says otherwise); a new account needs sign-up open.
  const returning = !!db().prepare("SELECT 1 FROM identities WHERE provider = ? AND subject = ?").get(provider, claims.subject);
  if (!(returning && config.allowedEmails.length === 0) && !isEmailAllowed(email)) {
    throw new HttpError(
      403,
      "not_allowed",
      config.allowedEmails.length > 0 || !ownerEmail() || signupOpen()
        ? `La cuenta ${email} no está autorizada para usar esta aplicación.`
        : `La cuenta ${email} no está autorizada para usar esta aplicación: por ahora no se pueden crear cuentas nuevas.`,
    );
  }
  const t = now();
  return transaction(() => {
    const known = db().prepare("SELECT user_id FROM identities WHERE provider = ? AND subject = ?").get(provider, claims.subject) as { user_id: string } | undefined;
    let userId = known?.user_id;
    if (!userId) {
      // An account from before identities were kept (signed in with this email), or this PC's documents.
      userId = (db().prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined)?.id;
      if (!userId && config.storageMode === "local") {
        const anyAccount = db().prepare("SELECT 1 FROM identities LIMIT 1").get();
        const local = db().prepare("SELECT id FROM users WHERE email = ?").get(LOCAL_EMAIL) as { id: string } | undefined;
        if (!anyAccount && local) {
          db().prepare("UPDATE users SET email = ? WHERE id = ?").run(email, local.id);
          userId = local.id;
        }
      }
      if (!userId) {
        userId = randomId(12);
        db().prepare("INSERT INTO users (id, email, name, picture, created_at) VALUES (?, ?, ?, ?, ?)").run(userId, email, claims.name ?? email, claims.picture, t);
      }
      db().prepare("INSERT INTO identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)").run(provider, claims.subject, userId, email, t);
      claimOwnerIfUnset(email);
    }
    const suspended = db().prepare("SELECT suspended_at FROM users WHERE id = ?").get(userId) as { suspended_at: number | null } | undefined;
    if (suspended?.suspended_at) {
      throw new HttpError(403, "suspended", `Esta cuenta está suspendida. Si creés que es un error, hablá con quien administra ${APP_NAME}.`);
    }
    db().prepare("UPDATE users SET email = ?, name = ?, picture = ?, last_login_at = ? WHERE id = ?").run(email, claims.name ?? email, claims.picture, t, userId);
    db().prepare("UPDATE identities SET email = ?, last_login_at = ? WHERE provider = ? AND subject = ?").run(email, t, provider, claims.subject);
    return plainUser(db().prepare("SELECT id, email, name, picture FROM users WHERE id = ?").get(userId) as unknown as User);
  });
}

export interface SessionInfo {
  id: number;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  device: string;
  current: boolean;
}

/** A short description of the browser and system from a User-Agent header. */
function describeDevice(ua: string | null): string {
  if (!ua) return "Navegador desconocido";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  const system = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return system ? `${browser} en ${system}` : browser;
}

export function listSessions(userId: string, currentToken: string | null | undefined): SessionInfo[] {
  const currentHash = currentToken ? sha256(currentToken) : "";
  const rows = db()
    .prepare("SELECT rowid AS id, token_hash, created_at, last_seen_at, expires_at, user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC")
    .all(userId, now()) as unknown as { id: number; token_hash: string; created_at: number; last_seen_at: number; expires_at: number; user_agent: string | null }[];
  return rows.map((r) => ({ id: r.id, createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at, device: describeDevice(r.user_agent), current: r.token_hash === currentHash }));
}

/** Closes one of the user's sessions (only theirs: the id alone is not enough). */
export function destroySessionById(userId: string, id: number): boolean {
  return Number(db().prepare("DELETE FROM sessions WHERE rowid = ? AND user_id = ?").run(id, userId).changes) > 0;
}

export function destroyOtherSessions(userId: string, currentToken: string | null | undefined): number {
  const keep = currentToken ? sha256(currentToken) : "";
  return Number(db().prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, keep).changes);
}

/** The ways the user signs in: the provider and the email it gave. */
export function identitiesOf(userId: string): { provider: string; email: string | null; createdAt: number; lastLoginAt: number | null }[] {
  const rows = db().prepare("SELECT provider, email, created_at, last_login_at FROM identities WHERE user_id = ? ORDER BY created_at").all(userId) as unknown as {
    provider: string;
    email: string | null;
    created_at: number;
    last_login_at: number | null;
  }[];
  return rows.map((r) => ({ provider: r.provider, email: r.email, createdAt: r.created_at, lastLoginAt: r.last_login_at }));
}

export function cleanupExpired() {
  const t = now();
  db().prepare("DELETE FROM sessions WHERE expires_at < ?").run(t);
  db().prepare("DELETE FROM oauth_states WHERE created_at < ?").run(t - 15 * 60 * 1000);
}
