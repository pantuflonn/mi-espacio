import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { db } from "./db";

/**
 * Ajustes › Seguridad › PIN (0.3.6): an optional PIN of 4 to 8 numbers, off until the person turns
 * it on. With it on, Miiseik asks for it each time it opens (each start of the app's server) and
 * before the important changes: changing or removing the PIN, closing the session and deleting the
 * account. It is kept hashed (scrypt) in this PC's database, per account.
 *
 * It keeps other people who use this PC out of the app; it does not encrypt the documents (they are
 * ordinary files in Documentos › Miiseik documentos). Forgotten: entering again with the account's
 * Google account removes it (pin/olvide).
 *
 * Only the database here: http.ts uses it (the gate), and it can't import the rest of the server.
 */

const KEY = "security.pin";
export const PIN_PATTERN = /^\d{4,8}$/;

/** What works while the app waits for the PIN: the lock screen itself, the session, the desktop app's checks and the accounts of this PC. */
const OPEN = ["/api/pin", "/api/session", "/api/escritorio", "/api/health", "/api/cuentas", "/api/social"];

interface PinState {
  unlocked: Set<string>;
  tries: Map<string, { fails: number; until: number }>;
}

// On globalThis: Next can load this module more than once (routes and pages), and they must agree.
const g = globalThis as typeof globalThis & { __miiseikPin?: PinState };
const state: PinState = (g.__miiseikPin ??= { unlocked: new Set(), tries: new Map() });

function stored(userId: string): string | null {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(userId, KEY) as { value: string } | undefined;
  return row?.value ?? null;
}

export function pinEnabled(userId: string): boolean {
  return !!stored(userId);
}

/** With a PIN, until it is typed after the app opened. */
export function pinLocked(userId: string): boolean {
  return pinEnabled(userId) && !state.unlocked.has(userId);
}

export function openWhileLocked(pathname: string): boolean {
  return OPEN.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function hash(pin: string, salt: Buffer): Buffer {
  return scryptSync(pin, salt, 32, { N: 16384, r: 8, p: 1 });
}

/** Saves a new PIN (the account stays unlocked: whoever set it just typed it). */
export function savePin(userId: string, pin: string) {
  if (!PIN_PATTERN.test(pin)) throw new Error("invalid pin");
  const salt = randomBytes(16);
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)").run(userId, KEY, `scrypt:${salt.toString("hex")}:${hash(pin, salt).toString("hex")}`);
  state.unlocked.add(userId);
  state.tries.delete(userId);
}

export function removePin(userId: string) {
  db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = ?").run(userId, KEY);
  state.tries.delete(userId);
}

export type PinCheck = { ok: true } | { ok: false; waitSeconds: number; left: number };

/** Fails in a row before waiting, and how long the first wait is (it doubles each time, up to 15 minutes). */
const FREE_TRIES = 5;
const FIRST_WAIT_MS = 30_000;
const MAX_WAIT_MS = 15 * 60_000;

/**
 * Checks a PIN. After 5 wrong ones in a row it waits 30 s, then 1 min, 2 min… (so 4 numbers can't be
 * tried one by one). A right one unlocks the account until the app closes.
 */
export function checkPin(userId: string, raw: unknown, clock = Date.now()): PinCheck {
  const t = state.tries.get(userId) ?? { fails: 0, until: 0 };
  if (t.until > clock) return { ok: false, waitSeconds: Math.ceil((t.until - clock) / 1000), left: 0 };
  const saved = stored(userId);
  if (!saved) return { ok: true };
  const [, saltHex, hashHex] = saved.split(":");
  const pin = typeof raw === "string" ? raw.trim() : "";
  const good = PIN_PATTERN.test(pin) && timingSafeEqual(hash(pin, Buffer.from(saltHex, "hex")), Buffer.from(hashHex, "hex"));
  if (good) {
    state.tries.delete(userId);
    state.unlocked.add(userId);
    return { ok: true };
  }
  t.fails += 1;
  let wait = 0;
  if (t.fails % FREE_TRIES === 0) {
    wait = Math.min(FIRST_WAIT_MS * 2 ** (t.fails / FREE_TRIES - 1), MAX_WAIT_MS);
    t.until = clock + wait;
  }
  state.tries.set(userId, t);
  return { ok: false, waitSeconds: Math.ceil(wait / 1000), left: FREE_TRIES - (t.fails % FREE_TRIES || FREE_TRIES) };
}

/** Asks for it again next time (tests, and after «Olvidé mi PIN»). */
export function lockAgain(userId: string) {
  state.unlocked.delete(userId);
}
