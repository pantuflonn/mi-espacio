import type { NextRequest } from "next/server";
import { cloudBlock, cloudPeople, cloudUnblock, isCloudId } from "@/server/cloud/people";
import { requireUser, route, type IdParams } from "@/server/http";
import { blockPerson, unblockPerson } from "@/server/people";

export const runtime = "nodejs";

/** Blocks someone: no follows either way, neither sees the other's profile, documents or comments. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  if (isCloudId(id) && cloudPeople(user)) await cloudBlock(user, id);
  else blockPerson(user, id);
  return new Response(null, { status: 204 });
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  if (isCloudId(id) && cloudPeople(user)) await cloudUnblock(user, id);
  else unblockPerson(user, id);
  return new Response(null, { status: 204 });
});
