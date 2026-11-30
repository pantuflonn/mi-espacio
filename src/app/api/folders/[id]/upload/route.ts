import type { NextRequest } from "next/server";
import { badRequest, json, readBytes, workspaceUser, route, type IdParams } from "@/server/http";
import { uploadDocument } from "@/server/workspace";

export const runtime = "nodejs";

/** Uploads a file from the computer into the folder. Body: the bytes; `X-File-Name`: the name (URI-encoded). */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const rawName = req.headers.get("x-file-name");
  if (!rawName) throw badRequest("Falta el nombre del archivo");
  const bytes = await readBytes(req);
  return json(await uploadDocument(user, (await params).id, decodeURIComponent(rawName), bytes), { status: 201 });
});
