import type { NextRequest } from "next/server";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { publicProfile } from "@/server/people";

export const runtime = "nodejs";

/** Someone's public profile (what any signed-in person can see of them). */
export const GET = route(async (req: NextRequest, { params }: IdParams) => json(publicProfile(requireUser(req), (await params).id)));
