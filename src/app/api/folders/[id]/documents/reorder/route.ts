import type { NextRequest } from "next/server";
import { json, readJson, workspaceUser, route, type IdParams } from "@/server/http";
import { reorderDocuments } from "@/server/workspace";

export const runtime = "nodejs";

export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const body = await readJson<{ ids?: unknown }>(req);
  await reorderDocuments(user, (await params).id, body.ids);
  return json({ ok: true });
});
