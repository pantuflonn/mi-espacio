import type { NextRequest } from "next/server";
import { pcScan } from "@/server/pc-folder";
import { json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { createBlankDocument, listDocuments, sortPreference } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { id } = await params;
  await pcScan(user);
  const sort = sortPreference(user, `sort.docs.${id}`, req.nextUrl.searchParams.get("sort"));
  return json({ sort, documents: listDocuments(user, id, sort) });
});

/** A new, empty document in this folder: `{ title, kind? }`, kind "text" (a .docx, the default), "tierlist" or "pizarra". */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<{ title?: unknown; kind?: unknown }>(req);
  return json(await createBlankDocument(user, (await params).id, body.title, body.kind), { status: 201 });
});
