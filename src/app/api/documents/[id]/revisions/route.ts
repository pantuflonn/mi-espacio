import type { NextRequest } from "next/server";
import { json, workspaceUser, route, type IdParams } from "@/server/http";
import { listRevisions } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  return json({ revisions: await listRevisions(user, (await params).id) });
});
