import type { NextRequest } from "next/server";
import { requireUser, route } from "@/server/http";
import { shelfFolderCover } from "@/server/people";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; folderId: string }> };

/** The cover of a folder someone shows on their profile. */
export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { id, folderId } = await params;
  const { bytes, mime, etag } = await shelfFolderCover(viewer, id, folderId);
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, ETag: etag, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" } });
});
