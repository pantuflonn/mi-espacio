import type { NextRequest } from "next/server";
import { json, workspaceUser, route } from "@/server/http";
import { reconcile } from "@/server/workspace";

export const runtime = "nodejs";

/** Re-reads folders and documents from Drive (changes made there, files deleted there). */
export const POST = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  return json(await reconcile(user));
});
