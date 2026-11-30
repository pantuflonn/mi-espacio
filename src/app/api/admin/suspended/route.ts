import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { suspendedAccounts } from "@/server/moderation";

export const runtime = "nodejs";

/** Suspended accounts. Administrator only. */
export const GET = route(async (req: NextRequest) => json(suspendedAccounts(requireUser(req))));
