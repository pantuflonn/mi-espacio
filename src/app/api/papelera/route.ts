import type { NextRequest } from "next/server";
import { badRequest, json, readJson, workspaceUser, route } from "@/server/http";
import { emptyTrash, listTrash, purgeTrash, restoreTrash, setAutoEmpty } from "@/server/papelera";

export const runtime = "nodejs";

/** Ajustes › Papelera: what is in it, and whether «Vaciar sola» is on. */
export const GET = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  return json(await listTrash(user));
});

/** `{ action: "restore" | "purge", kind: "folder" | "document", id }`. */
export const POST = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const body = (await readJson<{ action?: unknown; kind?: unknown; id?: unknown } | null>(req)) ?? {};
  if (body.action === "restore") return json(await restoreTrash(user, body.kind, body.id));
  if (body.action === "purge") {
    await purgeTrash(user, body.kind, body.id);
    return json(await listTrash(user));
  }
  throw badRequest("Acción inválida");
});

/** `{ autoEmpty }`: «Vaciar sola» on or off. */
export const PUT = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const body = (await readJson<{ autoEmpty?: unknown } | null>(req)) ?? {};
  if (typeof body.autoEmpty !== "boolean") throw badRequest("Falta autoEmpty");
  setAutoEmpty(user, body.autoEmpty);
  return json(await listTrash(user));
});

/** Vaciar papelera. */
export const DELETE = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  await emptyTrash(user);
  return json(await listTrash(user));
});
