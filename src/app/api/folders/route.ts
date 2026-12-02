import type { NextRequest } from "next/server";
import { pcScan } from "@/server/pc-folder";
import { json, readJson, workspaceUser, route } from "@/server/http";
import { createFolder, listFolders, sortPreference } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  // Folders and files added, renamed or moved in Documentos › Miiseik documentos.
  await pcScan(user);
  const sort = sortPreference(user, "sort.folders", req.nextUrl.searchParams.get("sort"));
  return json({ sort, folders: listFolders(user, sort) });
});

export const POST = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const body = await readJson<{ name?: unknown }>(req);
  return json(await createFolder(user, body.name), { status: 201 });
});
