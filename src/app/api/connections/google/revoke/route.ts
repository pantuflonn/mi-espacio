import type { NextRequest } from "next/server";
import { listConnections, revokeGoogle } from "@/server/connections/registry";
import { json, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** Withdraws every permission the app has in the Google account (Drive and Gmail), at Google. */
export const POST = route(async (req: NextRequest) => {
  const user = requireUser(req);
  await revokeGoogle(user);
  return json(listConnections(user));
});
