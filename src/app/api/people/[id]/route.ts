import type { NextRequest } from "next/server";
import { cloudPeople, cloudPublicProfile, isCloudId, withCloudCounts } from "@/server/cloud/people";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { publicProfile } from "@/server/people";

export const runtime = "nodejs";

/**
 * Someone's public profile (what any signed-in person can see of them). Someone from the cloud
 * has a UUID; the person's own profile is the one on this PC, with followers from the cloud.
 */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  if (isCloudId(id) && cloudPeople(user)) return json(await cloudPublicProfile(user, id));
  const profile = publicProfile(user, id);
  return json(profile.isMe && cloudPeople(user) ? await withCloudCounts(user, profile) : profile);
});
