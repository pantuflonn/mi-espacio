import type { NextRequest } from "next/server";
import { cloudPeople, cloudReport, isCloudId } from "@/server/cloud/people";
import { json, readJson, requireUser, route } from "@/server/http";
import { report } from "@/server/moderation";

export const runtime = "nodejs";

/** `{ targetId | commentId, reason, details? }`: reports a profile or a comment to the administrator. */
export const POST = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ targetId?: unknown }>(req);
  // Someone from the cloud is reported there (the administrator may be on another PC).
  if (typeof body?.targetId === "string" && isCloudId(body.targetId) && cloudPeople(user)) return json(await cloudReport(user, body), { status: 201 });
  return json(report(user, body), { status: 201 });
});
