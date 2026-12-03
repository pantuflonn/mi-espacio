import type { NextRequest } from "next/server";
import { deleteCloudAccount } from "@/server/cloud/delete-account";
import { loginMode } from "@/server/config";
import { db } from "@/server/db";
import { badRequest, json, readJson, requireUser, route } from "@/server/http";
import { requirePinFor } from "@/server/pin-guard";
import { identitiesOf, isRealAccount } from "@/server/session";

export const runtime = "nodejs";

/** The account's own data: id, email, how it signs in, since when. Only for its owner. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const row = db().prepare("SELECT created_at, last_login_at FROM users WHERE id = ?").get(user.id) as { created_at: number; last_login_at: number | null };
  return json({
    id: user.id,
    // Only "Usuario local" (local mode without accounts) has no email of its own.
    email: isRealAccount(user) ? user.email : null,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    login: loginMode(),
    identities: identitiesOf(user.id),
  });
});

/**
 * `{ confirm: "ELIMINAR", pin? }`: Ajustes › Cuenta › «Eliminar cuenta». Deletes the account on the
 * internet (profile, followers, what it showed, comments); the documents of this PC stay.
 */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body: { confirm?: unknown; pin?: unknown } = (await readJson<{ confirm?: unknown; pin?: unknown } | null>(req)) ?? {};
  if (body.confirm !== "ELIMINAR") throw badRequest("Escribí ELIMINAR para confirmar");
  requirePinFor(user.id, body.pin);
  await deleteCloudAccount(user);
  return json({ deleted: true });
});
