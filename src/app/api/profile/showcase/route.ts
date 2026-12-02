import type { NextRequest } from "next/server";
import { publishSoon } from "@/server/cloud/publish";
import { json, readJson, requireUser, route } from "@/server/http";
import { setShowcase } from "@/server/people";

export const runtime = "nodejs";

/** `{ ids }`: the documents in the showcase (up to four of your own), in order. */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { ids } = await readJson<{ ids?: unknown }>(req);
  const shown = await setShowcase(user, ids);
  // To the cloud in a moment, so friends see it from their PCs.
  publishSoon(user.id, 300);
  return json(shown);
});
