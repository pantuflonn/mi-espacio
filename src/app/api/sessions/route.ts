import type { NextRequest } from "next/server";
import { loginMode } from "@/server/config";
import { json, requireUser, route } from "@/server/http";
import { SESSION_COOKIE, listSessions } from "@/server/session";

export const runtime = "nodejs";

/** Where the account is signed in (browser and system, last activity). */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  if (loginMode() === "none") return json({ login: "none", sessions: [] });
  return json({ login: "google", sessions: listSessions(user.id, req.cookies.get(SESSION_COOKIE)?.value) });
});
