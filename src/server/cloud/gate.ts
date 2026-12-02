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

/** Whether this person still has to enter with Google before using the app. */
export function mustSignIn(userId: string): boolean {
  return cloudLoginRequired() && !hasCloudSession(userId);
}

export function openBeforeSignIn(pathname: string): boolean {
  return OPEN.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export const SIGN_IN_MESSAGE = `Entrá con tu cuenta de Google para usar ${APP_NAME}.`;
