import type { NextRequest } from "next/server";
import { json, workspaceUser, route } from "@/server/http";
import { recentDocuments } from "@/server/workspace";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => {
  const user = workspaceUser(req);
  const limit = Math.min(50, Math.max(1, Number(req.nextUrl.searchParams.get("limit") ?? 12) || 12));
  return json({ documents: recentDocuments(user, limit) });
});
