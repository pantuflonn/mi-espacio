import type { NextRequest } from "next/server";
import { requireUser, route, type IdParams } from "@/server/http";
import { avatarOf } from "@/server/people";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  requireUser(req);
  const { bytes, mime } = await avatarOf((await params).id);
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
});
