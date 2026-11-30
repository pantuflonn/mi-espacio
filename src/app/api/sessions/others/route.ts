import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { SESSION_COOKIE, destroyOtherSessions } from "@/server/session";

export const runtime = "nodejs";

/** Signs out everywhere except here. */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ closed: destroyOtherSessions(user.id, req.cookies.get(SESSION_COOKIE)?.value) });
});
