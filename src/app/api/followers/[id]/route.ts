import type { NextRequest } from "next/server";
import { cloudPeople, cloudRemoveFollower, isCloudId } from "@/server/cloud/people";
import { requireUser, route, type IdParams } from "@/server/http";
import { removeFollower } from "@/server/people";

export const runtime = "nodejs";

/** Takes the account `id` out of your followers. */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  if (isCloudId(id) && cloudPeople(user)) await cloudRemoveFollower(user, id);
  else removeFollower(user, id);
  return new Response(null, { status: 204 });
});
