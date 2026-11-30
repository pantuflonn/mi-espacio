import type { NextRequest } from "next/server";
import { json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { deleteDocument, getDocument, moveDocument, renameDocument } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  return json(getDocument(user, (await params).id));
});

/** `{ title }` renames, `{ folderId }` moves to another folder. */
export const PATCH = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { id } = await params;
  const body = await readJson<{ title?: unknown; folderId?: unknown }>(req);
  let doc = getDocument(user, id);
  if (body.title !== undefined) doc = await renameDocument(user, id, body.title);
  if (body.folderId !== undefined) doc = await moveDocument(user, id, body.folderId);
  return json(doc);
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  await deleteDocument(user, (await params).id);
  return json({ ok: true });
});
