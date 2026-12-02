import type { NextRequest } from "next/server";
import { cloudFollow, cloudPeople, cloudUnfollow, isCloudId } from "@/server/cloud/people";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { follow, unfollow } from "@/server/people";

export const runtime = "nodejs";

export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  return json(isCloudId(id) && cloudPeople(user) ? await cloudFollow(user, id) : follow(user, id));
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  return json(isCloudId(id) && cloudPeople(user) ? await cloudUnfollow(user, id) : unfollow(user, id));
});
