import type { NextRequest } from "next/server";
import { cloudFollowRequests, cloudPeople } from "@/server/cloud/people";
import { json, requireUser, route } from "@/server/http";
import { followRequests } from "@/server/people";

export const runtime = "nodejs";

/** Requests to follow the signed-in account (a private profile) waiting for an answer. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json(cloudPeople(user) ? await cloudFollowRequests(user) : followRequests(user));
});
