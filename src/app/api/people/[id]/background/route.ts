import type { NextRequest } from "next/server";
import { requireUser, route, type IdParams } from "@/server/http";
import { backgroundImageOf } from "@/server/people";

export const runtime = "nodejs";

/** The image of someone's profile background (the address changes with every new one, so it can be cached). */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const viewer = requireUser(req);
  const { bytes, mime } = await backgroundImageOf(viewer, (await params).id);
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
});
