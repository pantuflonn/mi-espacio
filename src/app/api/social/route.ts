import type { NextRequest } from "next/server";
import { syncCloudProfile } from "@/server/cloud/people";
import { cloudPing } from "@/server/cloud/ping";
import { socialLogout, socialStatus } from "@/server/cloud/session";
import { json, readJson, requireUser, route } from "@/server/http";
import { requirePinFor } from "@/server/pin-guard";

export const runtime = "nodejs";

/** Whether the person entered with Google, and with which account. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  // At most twice a day: the minimum version, and activity so the free project isn't paused.
  void cloudPing();
  // A profile change made without internet goes up now.
  void syncCloudProfile(user);
  return json(socialStatus(user));
});

/** `{ pin? }`: closes the session on this PC (the documents and the profile here stay as they are). */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body: { pin?: unknown } = (await readJson<{ pin?: unknown } | null>(req).catch(() => null)) ?? {};
  requirePinFor(user.id, body.pin);
  await socialLogout(user);
  return json(socialStatus(user));
});
