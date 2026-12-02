import type { NextRequest } from "next/server";
import { json, readBytes, workspaceUser, route, type IdParams } from "./http";
import { checkShownCover } from "./people";
import { coverContent, removeCover, setCover } from "./workspace";
import { LOCAL_IMAGE_MAX_BYTES } from "@/shared/limits";

/**
 * Cover image routes, shared by folders and documents. The image itself is kept in storage. On the
 * PC any image or GIF goes (up to 25 MB); something shown on the profile, up to 5 MB.
 */
export function coverHandlers(kind: "folder" | "document") {
  return {
    GET: route(async (req: NextRequest, { params }: IdParams) => {
      const user = workspaceUser(req);
      const cover = await coverContent(user, kind, (await params).id);
      if (req.headers.get("if-none-match") === cover.etag) return new Response(null, { status: 304, headers: { ETag: cover.etag } });
      return new Response(new Uint8Array(cover.bytes), {
        headers: { "Content-Type": cover.mime, ETag: cover.etag, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
      });
    }),
    PUT: route(async (req: NextRequest, { params }: IdParams) => {
      const user = workspaceUser(req);
      const id = (await params).id;
      const bytes = await readBytes(req, LOCAL_IMAGE_MAX_BYTES);
      checkShownCover(user, kind, id, bytes.length);
      await setCover(user, kind, id, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim());
      return json({ ok: true });
    }),
    DELETE: route(async (req: NextRequest, { params }: IdParams) => {
      const user = workspaceUser(req);
      await removeCover(user, kind, (await params).id);
      return json({ ok: true });
    }),
  };
}
