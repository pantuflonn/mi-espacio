import type { NextRequest } from "next/server";
import { json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { deleteFolder, getFolder, renameFolder } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  return json(getFolder(user, (await params).id));
});

export const PATCH = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<{ name?: unknown }>(req);
  return json(await renameFolder(user, (await params).id, body.name));
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  // To the Papelera, with what is inside; `folderIds`: the folders that went (the editor lets go of their documents).
  const folderIds = await deleteFolder(user, (await params).id);
  return json({ ok: true, folderIds });
});
