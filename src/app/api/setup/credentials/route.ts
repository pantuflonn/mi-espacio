import type { NextRequest } from "next/server";
import { json, readJson, requireUser, route } from "@/server/http";
import { saveCredentials, setupInfo } from "@/server/setup";

export const runtime = "nodejs";

/** Whether Google and Discord can be set up from Conexiones here (only the administrator), and the redirect addresses to register. */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json(setupInfo(req, user));
});

/** Saves the credentials created in Google Cloud or the Discord Developer Portal; the app restarts to apply them. */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json(saveCredentials(req, await readJson(req), user));
});
