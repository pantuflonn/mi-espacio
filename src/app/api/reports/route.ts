import type { NextRequest } from "next/server";
import { json, readJson, requireUser, route } from "@/server/http";
import { report } from "@/server/moderation";

export const runtime = "nodejs";

/** `{ targetId | commentId, reason, details? }`: reports a profile or a comment to the administrator. */
export const POST = route(async (req: NextRequest) => json(report(requireUser(req), await readJson(req)), { status: 201 }));
