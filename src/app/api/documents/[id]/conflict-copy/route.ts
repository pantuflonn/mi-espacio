import type { NextRequest } from "next/server";
import { json, readBytes, workspaceUser, route, type IdParams } from "@/server/http";
import { createConflictCopy } from "@/server/workspace";

export const runtime = "nodejs";

/** Keeps the editor's version as a new document when a newer one exists. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const bytes = await readBytes(req);
  return json(await createConflictCopy(user, (await params).id, bytes, req.nextUrl.searchParams.get("fileName") ?? undefined), { status: 201 });
});
