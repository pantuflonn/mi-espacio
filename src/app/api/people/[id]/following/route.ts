import type { NextRequest } from "next/server";
import { cloudFollowList, cloudPeople, cloudTarget } from "@/server/cloud/people";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { followList } from "@/server/people";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  const target = cloudPeople(user) ? cloudTarget(user, id) : null;
  return json(target ? await cloudFollowList(user, target, "following") : followList(user, id, "following"));
});
