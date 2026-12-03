import type { NextRequest } from "next/server";
import { json, workspaceUser, route, type IdParams } from "@/server/http";
import { listSubfolders, sortPreference } from "@/server/workspace";

export const runtime = "nodejs";

/** The folders inside a folder, in the same order as its documents (orden propio, nombre o recientes). */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { id } = await params;
  const sort = sortPreference(user, `sort.docs.${id}`, req.nextUrl.searchParams.get("sort"));
  return json({ sort, folders: listSubfolders(user, id, sort) });
});
