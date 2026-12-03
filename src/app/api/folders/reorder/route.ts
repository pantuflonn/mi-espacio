import type { NextRequest } from "next/server";
import { json, readJson, workspaceUser, route } from "@/server/http";
import { reorderFolders } from "@/server/workspace";

export const runtime = "nodejs";

export const POST = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const body = await readJson<{ ids?: unknown; parentId?: unknown }>(req);
  await reorderFolders(user, body.ids, body.parentId);
  return json({ ok: true });
});
