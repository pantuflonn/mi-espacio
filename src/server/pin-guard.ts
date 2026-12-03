import { HttpError } from "./http";
import { checkPin, pinEnabled } from "./pin";

/** Turns a failed check into the answer the app shows (wrong, or wait a bit). */
export function pinProblem(check: { waitSeconds: number; left: number }): HttpError {
  if (check.waitSeconds > 0) {
    const m = Math.ceil(check.waitSeconds / 60);
    const when = check.waitSeconds < 60 ? `${check.waitSeconds} segundos` : m === 1 ? "1 minuto" : `${m} minutos`;
    return new HttpError(429, "pin_wait", `Demasiados intentos. Esperá ${when} y probá de nuevo.`, { waitSeconds: check.waitSeconds });
  }
  return new HttpError(403, "pin_wrong", check.left > 0 ? `PIN incorrecto. Te quedan ${check.left} intentos antes de esperar.` : "PIN incorrecto.", { left: check.left });
}

/**
 * The important changes (closing the session, deleting the account, changing or removing the PIN)
 * ask for the PIN again when the account has one: `pin` comes with the request.
 */
export function requirePinFor(userId: string, pin: unknown) {
  if (!pinEnabled(userId)) return;
  if (pin === undefined || pin === null || pin === "") throw new HttpError(403, "pin_required", "Escribí tu PIN para confirmar");
  const check = checkPin(userId, pin);
  if (!check.ok) throw pinProblem(check);
}
