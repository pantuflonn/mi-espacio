import type { NextRequest } from "next/server";
import { badRequest, json, readBytes, workspaceUser, route, type IdParams } from "@/server/http";
import { storeExport } from "@/server/workspace";

export const runtime = "nodejs";

/** Stores an export made in the editor (PDF, PNG, Markdown…) in the document's folder. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const fileName = req.nextUrl.searchParams.get("fileName");
  if (!fileName) throw badRequest("Falta fileName");
  const bytes = await readBytes(req);
  return json(await storeExport(user, (await params).id, fileName, bytes), { status: 201 });
});
