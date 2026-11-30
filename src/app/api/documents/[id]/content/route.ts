import type { NextRequest } from "next/server";
import { badRequest, json, readBytes, workspaceUser, route, type IdParams } from "@/server/http";
import { documentContent, saveContent } from "@/server/workspace";

export const runtime = "nodejs";

function contentDisposition(kind: "inline" | "attachment", name: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** The document's file from Drive. `X-Content-Version` is the version to send back when saving. */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { doc, bytes, mime } = await documentContent(user, (await params).id);
  const download = req.nextUrl.searchParams.get("download") === "1";
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Content-Length": String(bytes.length),
      "Content-Disposition": contentDisposition(download ? "attachment" : "inline", doc.fileName),
      "X-Content-Version": String(doc.contentVersion),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

/**
 * Saves the editor's file to Drive. Query: `baseVersion` (required), `fileName` (the name the
 * editor saved under), `session` (editor session id). 409 means a newer version exists.
 */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const q = req.nextUrl.searchParams;
  const baseVersion = Number(q.get("baseVersion"));
  if (!Number.isInteger(baseVersion) || baseVersion < 1) throw badRequest("Falta baseVersion");
  const bytes = await readBytes(req);
  const doc = await saveContent(user, (await params).id, bytes, {
    baseVersion,
    fileName: q.get("fileName") ?? undefined,
    editorSession: q.get("session") ?? undefined,
  });
  return json(doc);
});
