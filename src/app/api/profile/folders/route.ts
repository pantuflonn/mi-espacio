import type { NextRequest } from "next/server";
import { publishSoon } from "@/server/cloud/publish";
import { json, readJson, requireUser, route } from "@/server/http";
import { setShelfFolders } from "@/server/people";

export const runtime = "nodejs";

/** `{ ids }`: the folders shown on the profile (their documents can be read and commented, never changed). */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ ids?: unknown }>(req);
  const shelf = await setShelfFolders(user, body.ids);
  // To the cloud in a moment, so friends see them from their PCs.
  publishSoon(user.id, 300);
  return json(shelf);
});
