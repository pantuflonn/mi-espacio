import type { NextRequest } from "next/server";
import { workspaceUser, route, type IdParams } from "@/server/http";
import { driveCopyContent } from "@/server/mirror";
import { getDocument } from "@/server/workspace";

export const runtime = "nodejs";

/** Downloads the copy kept in Drive (to keep a version changed there outside the app). */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = workspaceUser(req);
  const { id } = await params;
  const doc = getDocument(user, id);
  const bytes = await driveCopyContent(user, id);
  const name = `${doc.title} (copia de Drive).${doc.ext}`;
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, "Cache-Control": "no-store" },
  });
});
