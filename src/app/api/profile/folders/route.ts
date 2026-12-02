import type { NextRequest } from "next/server";
import { json, readJson, requireUser, route } from "@/server/http";
import { setShelfFolders } from "@/server/people";

export const runtime = "nodejs";

/** `{ ids }`: the folders shown on the profile (their documents can be read and commented, never changed). */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ ids?: unknown }>(req);
  return json(await setShelfFolders(user, body.ids));
});
