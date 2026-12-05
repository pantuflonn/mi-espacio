import type { NextRequest } from "next/server";
import { HttpError, badRequest, json, readJson, requireUser, route } from "@/server/http";
import { PIN_PATTERN, checkPin, pinEnabled, pinLocked, removePin, savePin } from "@/server/pin";
import { pinAvailable } from "@/server/pin-reset";
import { pinProblem, requirePinFor } from "@/server/pin-guard";

export const runtime = "nodejs";

/** Ajustes › Seguridad › PIN: whether it is on, and whether the app still waits for it. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ enabled: pinEnabled(user.id), locked: pinLocked(user.id), available: pinAvailable(user.id) });
});

/** `{ pin }`: the lock screen. Right: the app opens until it closes. */
export const POST = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body: { pin?: unknown } = (await readJson<{ pin?: unknown } | null>(req)) ?? {};
  const check = checkPin(user.id, body.pin);
  if (!check.ok) throw pinProblem(check);
  return json({ enabled: pinEnabled(user.id), locked: false });
});

/** `{ pin, current? }`: turns the PIN on, or changes it (then `current` is the one it has now). */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  if (!pinAvailable(user.id)) throw new HttpError(409, "pin_unavailable", "El PIN se puede usar en la app de escritorio, con tu cuenta de Google.");
  const body: { pin?: unknown; current?: unknown } = (await readJson<{ pin?: unknown; current?: unknown } | null>(req)) ?? {};
  requirePinFor(user.id, body.current);
  const pin = typeof body.pin === "string" ? body.pin.trim() : "";
  if (!PIN_PATTERN.test(pin)) throw badRequest("El PIN tiene que tener de 4 a 8 números");
  savePin(user.id, pin);
  return json({ enabled: true, locked: false });
});

/** `{ current }`: turns the PIN off. */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body: { current?: unknown } = (await readJson<{ current?: unknown } | null>(req).catch(() => null)) ?? {};
  requirePinFor(user.id, body.current);
  removePin(user.id);
  return json({ enabled: false, locked: false });
});
