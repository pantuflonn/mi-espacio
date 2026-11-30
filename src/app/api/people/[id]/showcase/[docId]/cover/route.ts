import type { NextRequest } from "next/server";
import { requireUser, route } from "@/server/http";
import { showcaseCover } from "@/server/people";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; docId: string }> };

export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { id, docId } = await params;
  const { bytes, mime, etag } = await showcaseCover(viewer, id, docId);
  // no-cache: the browser asks again each time (ETag answers 304 quickly), so a cover stops
  // showing as soon as its owner hides the document or blocks the viewer.
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, ETag: etag, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
});
