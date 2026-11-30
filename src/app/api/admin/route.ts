import type { NextRequest } from "next/server";
import { json, readJson, requireUser, route } from "@/server/http";
import { adminOverview, setAdminSettings } from "@/server/moderation";

export const runtime = "nodejs";

/** Ajustes › Administración: how sign-in and sign-up are set, accounts and open reports. Administrator only. */
export const GET = route(async (req: NextRequest) => json(adminOverview(requireUser(req))));

/** `{ signupOpen }`: whether new accounts can be created. */
export const PATCH = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json(setAdminSettings(user, await readJson(req)));
});
