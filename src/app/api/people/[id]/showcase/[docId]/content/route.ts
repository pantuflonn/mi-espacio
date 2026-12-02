import type { NextRequest } from "next/server";
import { cloudPeople, cloudShowcaseContent, isCloudId } from "@/server/cloud/people";
import { requireUser, route } from "@/server/http";
import { showcaseContent } from "@/server/people";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; docId: string }> };

/** A showcased document, to read in the editor (read-only). There is no way to save it back. */
export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { id, docId } = await params;
  const { bytes, mime, fileName } = isCloudId(id) && cloudPeople(viewer) ? await cloudShowcaseContent(viewer, id, docId) : await showcaseContent(viewer, id, docId);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-File-Name": encodeURIComponent(fileName),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    },
  });
});
