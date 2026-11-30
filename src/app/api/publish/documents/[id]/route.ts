import type { NextRequest } from "next/server";
import { json, readBytes, requireUser, route, type IdParams } from "@/server/http";
import { publishDocument, unpublishDocument } from "@/server/published";

export const runtime = "nodejs";

/** Body: the document's bytes. Query: `folderId`, `fileName`. The copy others read on your profile. */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const q = req.nextUrl.searchParams;
  const bytes = await readBytes(req);
  return json(await publishDocument(user, (await params).id, q.get("folderId"), q.get("fileName"), bytes));
});

/** Withdraws the copy (the document on your PC is not touched). */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  await unpublishDocument(requireUser(req), (await params).id);
  return new Response(null, { status: 204 });
});
