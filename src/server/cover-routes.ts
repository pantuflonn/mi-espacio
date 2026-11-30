import type { NextRequest } from "next/server";
import { json, readBytes, workspaceUser, route, type IdParams } from "./http";
import { coverContent, removeCover, setCover } from "./workspace";

/** Cover image routes, shared by folders and documents. The image itself is kept in Drive. */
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
      const bytes = await readBytes(req, 8 * 1024 * 1024);
      await setCover(user, kind, (await params).id, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim());
      return json({ ok: true });
    }),
    DELETE: route(async (req: NextRequest, { params }: IdParams) => {
      const user = workspaceUser(req);
      await removeCover(user, kind, (await params).id);
      return json({ ok: true });
    }),
  };
}
