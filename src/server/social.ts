import { randomId } from "./crypto";
import { db, now, transaction } from "./db";
import { HttpError, badRequest } from "./http";
import type { User } from "./session";
import { getPreference, setPreference } from "./workspace";

/**
 * How people relate to each other here, at the lowest level: unique usernames, public or private
 * profiles, follow requests (for private profiles), blocks and suspended accounts. people.ts turns
 * this into what pages see; every rule about who may see whom is `canSeeProfile`.
 */

// ---------- usernames ----------

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

/** Words that would read as part of the app (or impersonate it), not as a person. */
const RESERVED = new Set([
  "admin", "administrador", "administracion", "moderador", "moderacion", "soporte", "ayuda", "sistema", "root", "api", "app",
  "perfil", "login", "ajustes", "conexiones", "buscar", "carpeta", "carpetas", "documento", "documentos", "inicio",
  "miespacio", "mi.espacio", "mi_espacio", "null", "undefined", "usuario.local", "anonimo", "miiseik",
]);

/** Why a username can't be used (in plain words), or null when it's fine. Expects it lowercased. */
export function usernameProblem(name: string): string | null {
  if (name.length < USERNAME_MIN) return `El nombre de usuario tiene que tener al menos ${USERNAME_MIN} caracteres`;
  if (name.length > USERNAME_MAX) return `El nombre de usuario puede tener hasta ${USERNAME_MAX} caracteres`;
  if (!/^[a-z0-9._]+$/.test(name)) return "Usá solo letras sin tilde, números, punto (.) y guion bajo (_)";
  if (!/^[a-z0-9]/.test(name)) return "El nombre de usuario tiene que empezar con una letra o un número";
  if (name.endsWith(".") || name.includes("..")) return "El punto no puede ir al final ni repetido";
  if (!/[a-z]/.test(name)) return "El nombre de usuario tiene que tener al menos una letra";
  if (RESERVED.has(name)) return "Ese nombre de usuario está reservado";
  return null;
}

function slug(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._]+/, "")
    .slice(0, USERNAME_MAX)
    .replace(/\.+$/, "");
}

function takenBy(name: string): string | null {
  const row = db().prepare("SELECT id FROM users WHERE username = ?").get(name) as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * The account's username, chosen automatically the first time from the name it shows (never from
 * its email, which stays private). The person can change it from their profile.
 */
export function usernameOf(user: Pick<User, "id" | "name" | "email">): string {
  const row = db().prepare("SELECT username FROM users WHERE id = ?").get(user.id) as { username: string | null } | undefined;
  if (row?.username) return row.username;
  // From the name chosen in Mi espacio, never from the Google account's.
  const shown = getPreference(user as User, "profile.name") || "usuario";
  let base = slug(shown);
  if (usernameProblem(base) !== null) base = slug(`${base}.usuario`);
  if (usernameProblem(base) !== null) base = "usuario";
  for (let i = 0; i < 500; i++) {
    const suffix = i === 0 ? "" : String(i + 1);
    const candidate = base.slice(0, USERNAME_MAX - suffix.length).replace(/\.+$/, "") + suffix;
    if (usernameProblem(candidate) !== null || takenBy(candidate)) continue;
    db().prepare("UPDATE users SET username = ? WHERE id = ? AND username IS NULL").run(candidate, user.id);
    const got = db().prepare("SELECT username FROM users WHERE id = ?").get(user.id) as { username: string | null };
    if (got.username) return got.username;
  }
  const fallback = `usuario${randomId(6).toLowerCase().replace(/[^a-z0-9]/g, "")}`.slice(0, USERNAME_MAX);
  db().prepare("UPDATE users SET username = ? WHERE id = ? AND username IS NULL").run(fallback, user.id);
  return (db().prepare("SELECT username FROM users WHERE id = ?").get(user.id) as { username: string }).username;
}

/** The username asked for, checked (format, reserved words, another account here) but not saved. */
export function checkUsername(user: User, raw: unknown): string {
  if (typeof raw !== "string") throw badRequest("Falta el nombre de usuario");
  const name = raw.trim().replace(/^@+/, "").toLowerCase();
  const problem = usernameProblem(name);
  if (problem) throw badRequest(problem);
  const owner = takenBy(name);
  if (owner && owner !== user.id) throw new HttpError(409, "username_taken", "Ese nombre de usuario ya lo usa otra cuenta");
  return name;
}

export function setUsername(user: User, raw: unknown): string {
  const name = checkUsername(user, raw);
  usernameOf(user);
  try {
    db().prepare("UPDATE users SET username = ? WHERE id = ?").run(name, user.id);
  } catch {
    throw new HttpError(409, "username_taken", "Ese nombre de usuario ya lo usa otra cuenta");
  }
  return name;
}

/** The account id behind an @username, or null. */
export function idForUsername(raw: string): string | null {
  return takenBy(raw.replace(/^@+/, "").toLowerCase());
}

// ---------- privacy ----------

export function isPrivate(userId: string): boolean {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'profile.private'").get(userId) as { value: string } | undefined;
  return row?.value === "1";
}

/** Public or private. Going public lets in everyone who had asked to follow. */
export function setPrivate(user: User, value: unknown): boolean {
  if (typeof value !== "boolean") throw badRequest("Elegí si el perfil es público o privado");
  setPreference(user, "profile.private", value ? "1" : "0");
  if (!value) {
    transaction(() => {
      const t = now();
      db()
        .prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) SELECT requester_id, target_id, ? FROM follow_requests WHERE target_id = ?")
        .run(t, user.id);
      db().prepare("DELETE FROM follow_requests WHERE target_id = ?").run(user.id);
    });
  }
  return value;
}

// ---------- relationships ----------

export function isFollowing(follower: string, followee: string): boolean {
  return !!db().prepare("SELECT 1 FROM follows WHERE follower_id = ? AND followee_id = ?").get(follower, followee);
}

export function hasRequested(requester: string, target: string): boolean {
  return !!db().prepare("SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?").get(requester, target);
}

export function hasBlocked(blocker: string, blocked: string): boolean {
  return !!db().prepare("SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?").get(blocker, blocked);
}

/** Either of the two blocked the other. */
export function blockedBetween(a: string, b: string): boolean {
  return !!db().prepare("SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)").get(a, b, b, a);
}

export function isSuspended(userId: string): boolean {
  const row = db().prepare("SELECT suspended_at FROM users WHERE id = ?").get(userId) as { suspended_at: number | null } | undefined;
  return !!row?.suspended_at;
}

/**
 * Whether `viewer` sees the whole profile of `ownerId` (bio, linked accounts, Favoritos, the
 * folders shown there and their documents, followers and following): always their own; never
 * across a block or a suspended account; a private profile only for those who follow it.
 */
export function canSeeProfile(viewer: Pick<User, "id">, ownerId: string): boolean {
  if (viewer.id === ownerId) return true;
  if (isSuspended(ownerId) || blockedBetween(viewer.id, ownerId)) return false;
  return !isPrivate(ownerId) || isFollowing(viewer.id, ownerId);
}

/** Follows, or asks to follow a private profile. Returns what happened. */
export function startFollowing(viewer: User, targetId: string): "following" | "requested" {
  if (targetId === viewer.id) throw badRequest("No podés seguirte a vos mismo");
  if (blockedBetween(viewer.id, targetId)) throw new HttpError(403, "blocked", "No podés seguir a esta cuenta");
  if (isFollowing(viewer.id, targetId)) return "following";
  if (isPrivate(targetId)) {
    db().prepare("INSERT OR IGNORE INTO follow_requests (requester_id, target_id, created_at) VALUES (?, ?, ?)").run(viewer.id, targetId, now());
    return "requested";
  }
  db().prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(viewer.id, targetId, now());
  return "following";
}

/** Stops following, or withdraws a pending request. */
export function stopFollowing(viewer: User, targetId: string) {
  db().prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").run(viewer.id, targetId);
  db().prepare("DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?").run(viewer.id, targetId);
}

/** Accepts someone's request to follow `owner` (only requests made to the owner). */
export function acceptRequest(owner: User, requesterId: string): boolean {
  return transaction(() => {
    const gone = Number(db().prepare("DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?").run(requesterId, owner.id).changes);
    if (!gone) return false;
    if (!blockedBetween(owner.id, requesterId)) {
      db().prepare("INSERT OR IGNORE INTO follows (follower_id, followee_id, created_at) VALUES (?, ?, ?)").run(requesterId, owner.id, now());
    }
    return true;
  });
}

export function rejectRequest(owner: User, requesterId: string): boolean {
  return Number(db().prepare("DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?").run(requesterId, owner.id).changes) > 0;
}

/** Takes someone out of the owner's followers (they can ask again; a block keeps them out). */
export function removeFollower(owner: User, followerId: string): boolean {
  return Number(db().prepare("DELETE FROM follows WHERE follower_id = ? AND followee_id = ?").run(followerId, owner.id).changes) > 0;
}

/** Blocking ends every link between the two accounts: follows and requests, both ways. */
export function block(viewer: User, targetId: string) {
  if (targetId === viewer.id) throw badRequest("No podés bloquearte a vos mismo");
  transaction(() => {
    db().prepare("INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)").run(viewer.id, targetId, now());
    db().prepare("DELETE FROM follows WHERE (follower_id = ? AND followee_id = ?) OR (follower_id = ? AND followee_id = ?)").run(viewer.id, targetId, targetId, viewer.id);
    db().prepare("DELETE FROM follow_requests WHERE (requester_id = ? AND target_id = ?) OR (requester_id = ? AND target_id = ?)").run(viewer.id, targetId, targetId, viewer.id);
  });
}

export function unblock(viewer: User, targetId: string) {
  db().prepare("DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?").run(viewer.id, targetId);
}

// ---------- suspended accounts (the administrator) ----------

export function suspend(userId: string, reason: string) {
  db().prepare("UPDATE users SET suspended_at = ?, suspended_reason = ? WHERE id = ?").run(now(), reason.slice(0, 300), userId);
  db().prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

export function unsuspend(userId: string) {
  db().prepare("UPDATE users SET suspended_at = NULL, suspended_reason = NULL WHERE id = ?").run(userId);
}
