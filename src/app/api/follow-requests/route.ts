import type { NextRequest } from "next/server";
import { json, requireUser, route } from "@/server/http";
import { followRequests } from "@/server/people";

export const runtime = "nodejs";

/** Requests to follow the signed-in account (a private profile) waiting for an answer. */
export const GET = route(async (req: NextRequest) => json(followRequests(requireUser(req))));
