import type { NextRequest } from "next/server";
import { cloudPeople, cloudShelf, isCloudId } from "@/server/cloud/people";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { shelf } from "@/server/people";

export const runtime = "nodejs";

/**
 * The folders someone shows on their profile, with their documents (empty if the viewer can't see
 * the profile). Someone from the cloud: what their PC published there (cloud/publish.ts).
 */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  if (isCloudId(id)) return json(cloudPeople(user) ? await cloudShelf(user, id) : { folders: [] });
  return json(shelf(user, id));
});
