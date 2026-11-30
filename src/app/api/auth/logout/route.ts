import type { NextRequest } from "next/server";
import { config } from "@/server/config";
import { json, route } from "@/server/http";
import { SESSION_COOKIE, destroySession } from "@/server/session";

export const runtime = "nodejs";

export const POST = route(async (req: NextRequest) => {
  destroySession(req.cookies.get(SESSION_COOKIE)?.value);
  const res = json({ ok: true });
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: config.secureCookies, sameSite: "lax", path: "/", maxAge: 0 });
  return res;
});
