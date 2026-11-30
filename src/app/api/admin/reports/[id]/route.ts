import type { NextRequest } from "next/server";
import { readJson, requireUser, route, type IdParams } from "@/server/http";
import { resolveReport } from "@/server/moderation";

export const runtime = "nodejs";

/** `{ action: "dismiss" | "delete-comment" | "suspend", reason? }`: closes a report. Administrator only. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  resolveReport(user, (await params).id, await readJson(req));
  return new Response(null, { status: 204 });
});
