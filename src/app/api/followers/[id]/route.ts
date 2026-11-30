import type { NextRequest } from "next/server";
import { requireUser, route, type IdParams } from "@/server/http";
import { removeFollower } from "@/server/people";

export const runtime = "nodejs";

/** Takes the account `id` out of your followers. */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  removeFollower(requireUser(req), (await params).id);
  return new Response(null, { status: 204 });
});
