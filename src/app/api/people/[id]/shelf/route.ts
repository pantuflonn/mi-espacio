import type { NextRequest } from "next/server";
import { isCloudId } from "@/server/cloud/people";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { shelf } from "@/server/people";

export const runtime = "nodejs";

/**
 * The folders someone shows on their profile, with their documents (empty if the viewer can't see
 * the profile). Someone from the cloud: none yet (what is shown there needs the R2 Worker).
 */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const id = (await params).id;
  return json(isCloudId(id) ? { folders: [] } : shelf(user, id));
});
