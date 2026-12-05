import { cloudEnabled } from "./cloud/config";
import { isGuest } from "./cloud/gate";
import { isDesktop } from "./escritorio";

/**
 * «¿Olvidaste tu PIN?»: entering again with the account's Google account removes it (cloud/session.ts
 * › finishSocialLogin, when it comes back to this return path and to the same account of this PC).
 * Another Google account enters its own account instead, so it never opens this one.
 */
export const PIN_RESET_RETURN = "/bloqueo?olvide=1";

/**
 * The PIN needs a way back if it is forgotten: that's the Google account, so it is offered in the
 * desktop app with lo social. (MIISEIK_PIN_PRUEBA=1 shows it in test installs without lo social.)
 */
export function pinAvailable(userId?: string): boolean {
  // Modo local has no Google account to get back in with.
  if (userId && isGuest(userId)) return false;
  return (isDesktop() && cloudEnabled()) || process.env.MIISEIK_PIN_PRUEBA === "1";
}
