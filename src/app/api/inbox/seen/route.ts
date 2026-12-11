import type { NextRequest } from "next/server";
import { markInboxSeen } from "@/server/cloud/inbox";
import { json, readJson, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** `{ upTo?: number }`: the notices up to then (the newest one shown) count as seen on this PC. */
export const POST = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ upTo?: unknown }>(req).catch(() => ({ upTo: undefined }));
  return json({ seenAt: markInboxSeen(user, typeof body.upTo === "number" ? body.upTo : NaN) });
});
