import type { NextRequest } from "next/server";
import { json, notFound, requireUser, route, type IdParams } from "@/server/http";
import { destroySessionById } from "@/server/session";

export const runtime = "nodejs";

/** Closes one of the account's sessions (on another device, for example). */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = Number((await params).id);
  if (!Number.isInteger(id) || !destroySessionById(user.id, id)) throw notFound("Esa sesión ya no existe");
  return json({ ok: true });
});
