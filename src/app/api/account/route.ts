import type { NextRequest } from "next/server";
import { loginMode } from "@/server/config";
import { db } from "@/server/db";
import { json, requireUser, route } from "@/server/http";
import { identitiesOf } from "@/server/session";

export const runtime = "nodejs";

/** The account's own data: id, email, how it signs in, since when. Only for its owner. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const row = db().prepare("SELECT created_at, last_login_at FROM users WHERE id = ?").get(user.id) as { created_at: number; last_login_at: number | null };
  const local = loginMode() === "none";
  return json({
    id: user.id,
    email: local ? null : user.email,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    login: loginMode(),
    identities: identitiesOf(user.id),
  });
});
