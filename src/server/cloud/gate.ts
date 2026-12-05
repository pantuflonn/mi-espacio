import { APP_NAME } from "@/shared/brand";
import { db } from "../db";
import { cloudLoginRequired } from "./config";

/**
 * The entrance of the desktop app (decision of 2-dic): Miiseik is used with a Google account. The
 * first time, every page shows «Entrar con Google» and the API answers 401 `signin_required`; once
 * the person entered, the session is kept on this PC (connections table, encrypted) and nothing
 * asks again: not when the app closes, not when the PC restarts, not without internet.
 *
 * Only the database and the settings here: http.ts uses it, and it can't import the rest of the
 * social side (that imports http.ts).
 */

/** The cloud session's row in the connections table. */
export const CLOUD_PROVIDER = "miiseik";

/** What works before entering: the entrance itself, the session the page reads, the accounts of this PC and the health check. */
const OPEN = ["/api/social", "/api/session", "/api/escritorio", "/api/health", "/api/cuentas"];

export function hasCloudSession(userId: string): boolean {
  return !!db().prepare("SELECT 1 FROM connections WHERE user_id = ? AND provider = ?").get(userId, CLOUD_PROVIDER);
}

/** Whether this person still has to enter with Google before using the app (not in modo local). */
export function mustSignIn(userId: string): boolean {
  return cloudLoginRequired() && !hasCloudSession(userId) && !isGuest(userId);
}

/**
 * Modo local (0.4.1): the PC's «Usuario local» (no Google account), chosen on the entrance with
 * «Usar sin cuenta». It writes, keeps folders and decorates its profile on this PC, without the
 * social side (no people, follows or anything in the cloud). Entering with Google later takes
 * everything to that account (modo-local.ts).
 */
export const GUEST_PREF = "guest.mode";
export const GUEST_EMAIL = "local@localhost";

export function isGuest(userId: string): boolean {
  const r = db()
    .prepare("SELECT 1 FROM users u JOIN preferences p ON p.user_id = u.id AND p.key = ? AND p.value = '1' WHERE u.id = ? AND u.email = ?")
    .get(GUEST_PREF, userId, GUEST_EMAIL);
  return !!r;
}

/** The social side's routes (except one's own profile): modo local has none. */
const SOCIAL = ["/api/people", "/api/followers", "/api/follow-requests", "/api/blocks", "/api/reports", "/api/admin", "/api/publish"];

export function guestBlocked(userId: string, pathname: string): boolean {
  if (!SOCIAL.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return false;
  if (pathname === `/api/people/${userId}` || pathname.startsWith(`/api/people/${userId}/`)) return false;
  return isGuest(userId);
}

export const GUEST_MESSAGE = "En modo local no hay parte social. Entrá con Google para buscar a tus amigos, seguirlos y mostrarles tu perfil.";

export function openBeforeSignIn(pathname: string): boolean {
  return OPEN.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export const SIGN_IN_MESSAGE = `Entrá con tu cuenta de Google para usar ${APP_NAME}.`;
