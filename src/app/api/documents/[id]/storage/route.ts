import type { NextRequest } from "next/server";
import { badRequest, json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { replaceDriveCopy, setStorageChoice } from "@/server/mirror";
import { getDocument } from "@/server/workspace";

export const runtime = "nodejs";

/** `{ choice: "local" | "drive" | "both" }`: keep the document on this PC, in Drive, or both. */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { id } = await params;
  const { choice } = await readJson<{ choice?: unknown }>(req);
  await setStorageChoice(user, id, choice);
  return json(getDocument(user, id));
});

/** `{ action: "replace" }`: the Drive copy changed outside the app; replace it with the app's version. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { id } = await params;
  const { action } = await readJson<{ action?: unknown }>(req);
  if (action !== "replace") throw badRequest("Acción inválida");
  await replaceDriveCopy(user, id);
  return json(getDocument(user, id));
});
