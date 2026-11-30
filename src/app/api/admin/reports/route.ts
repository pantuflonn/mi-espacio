import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { listReports } from "@/server/moderation";

export const runtime = "nodejs";

/** Reports: `?status=open` (default) or `closed`. Administrator only. */
export const GET = route(async (req: NextRequest) =>
  json(listReports(requireUser(req), req.nextUrl.searchParams.get("status") === "closed" ? "closed" : "open")),
);
