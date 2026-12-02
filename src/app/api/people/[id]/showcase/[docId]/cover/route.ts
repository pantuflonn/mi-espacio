import type { NextRequest } from "next/server";
import { cloudPeople, cloudShownCover, isCloudId } from "@/server/cloud/people";
import { requireUser, route } from "@/server/http";
import { showcaseCover } from "@/server/people";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; docId: string }> };

export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { id, docId } = await params;
  if (isCloudId(id) && cloudPeople(viewer)) {
    // From the cloud: the file's name changes with the cover, so it never changes (cached for good).
    const c = await cloudShownCover(viewer, id, req.nextUrl.searchParams.get("f"));
    return new Response(new Uint8Array(c.bytes), { headers: { "Content-Type": c.mime, "Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" } });
  }
  const { bytes, mime, etag } = await showcaseCover(viewer, id, docId);
  // no-cache: the browser asks again each time (ETag answers 304 quickly), so a cover stops
  // showing as soon as its owner hides the document or blocks the viewer.
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, ETag: etag, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
});
