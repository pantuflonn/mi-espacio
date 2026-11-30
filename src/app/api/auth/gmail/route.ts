import type { NextRequest } from "next/server";
import { revokeGrant } from "@/server/google/oauth";
import { json, requireUser, route } from "@/server/http";

export const runtime = "nodejs";

/** Disconnects Gmail only; Drive keeps working. */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  await revokeGrant(user.id, "gmail");
  return json({ ok: true });
});
