import type { NextRequest } from "next/server";
import { json, workspaceUser, route } from "@/server/http";
import { search } from "@/server/workspace";

export const runtime = "nodejs";

/** Searches folder and document names; `content=1` also searches inside documents (Google Drive full text). */
export const GET = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const q = req.nextUrl.searchParams.get("q") ?? "";
  return json(await search(user, q, req.nextUrl.searchParams.get("content") === "1"));
});
