import type { NextRequest } from "next/server";
import { cloudPing } from "@/server/cloud/ping";
import { socialLogout, socialStatus } from "@/server/cloud/session";
import { json, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** Whether the person entered the social side, and with which account. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  // At most twice a day: the minimum version, and activity so the free project isn't paused.
  void cloudPing();
  return json(socialStatus(user));
});

/** Leaves the social side on this PC (the documents and the profile here stay as they are). */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  await socialLogout(user);
  return json(socialStatus(user));
});
