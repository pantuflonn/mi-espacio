import type { NextRequest } from "next/server";
import { cloudBlocked, cloudPeople } from "@/server/cloud/people";
import { json, requireUser, route } from "@/server/http";
import { blockedPeople } from "@/server/people";

export const runtime = "nodejs";

/** The accounts you blocked (Ajustes › Privacidad). */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json(cloudPeople(user) ? await cloudBlocked(user) : blockedPeople(user));
});
