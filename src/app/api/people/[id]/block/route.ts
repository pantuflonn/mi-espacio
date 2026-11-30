import type { NextRequest } from "next/server";
import { requireUser, route, type IdParams } from "@/server/http";
import { blockPerson, unblockPerson } from "@/server/people";

export const runtime = "nodejs";

/** Blocks someone: no follows either way, neither sees the other's profile, documents or comments. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  blockPerson(requireUser(req), (await params).id);
  return new Response(null, { status: 204 });
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  unblockPerson(requireUser(req), (await params).id);
  return new Response(null, { status: 204 });
});
