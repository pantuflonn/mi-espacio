import type { NextRequest } from "next/server";
import { json, workspaceUser, route } from "@/server/http";
import { restoreRevision, revisionContent } from "@/server/workspace";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string; rev: string }> };

/** Downloads an earlier version. */
export const GET = route(async (req: NextRequest, { params }: Ctx) => {
  const user = workspaceUser(req);
  const { id, rev } = await params;
  const { doc, bytes, mime } = await revisionContent(user, id, rev);
  const name = `${doc.title} (versión anterior).${doc.ext}`;
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": mime,
      "Content-Disposition": `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "Cache-Control": "no-store",
    },
  });
});

/** Restores an earlier version as the newest one (the current one stays in the history). */
export const POST = route(async (req: NextRequest, { params }: Ctx) => {
  const user = workspaceUser(req);
  const { id, rev } = await params;
  return json(await restoreRevision(user, id, rev));
});
