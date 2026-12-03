import type { NextRequest } from "next/server";
import { pcScan } from "@/server/pc-folder";
import { purgeExpired } from "@/server/papelera";
import { json, readJson, workspaceUser, route } from "@/server/http";
import { allFolders, createFolder, listFolders, sortPreference } from "@/server/workspace";

export const runtime = "nodejs";

/** Inicio's folders; `?all=1`: every folder, with its path (to move a document anywhere). */
export const GET = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  // Folders and files added, renamed or moved in Documentos › Miiseik documentos.
  await pcScan(user);
  // Papelera › «Vaciar sola», if it is on.
  await purgeExpired(user).catch((e) => console.warn("[papelera] vaciar sola:", e instanceof Error ? e.message : e));
  if (req.nextUrl.searchParams.get("all") === "1") return json({ folders: allFolders(user) });
  const sort = sortPreference(user, "sort.folders", req.nextUrl.searchParams.get("sort"));
  return json({ sort, folders: listFolders(user, sort) });
});

/** `{ name, parentId? }`: a folder on Inicio, or inside another one. */
export const POST = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const body = await readJson<{ name?: unknown; parentId?: unknown }>(req);
  return json(await createFolder(user, body.name, body.parentId), { status: 201 });
});
