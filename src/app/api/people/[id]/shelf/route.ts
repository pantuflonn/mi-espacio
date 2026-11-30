import type { NextRequest } from "next/server";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { shelf } from "@/server/people";

export const runtime = "nodejs";

/** The folders someone shows on their profile, with their documents (empty if the viewer can't see the profile). */
export const GET = route(async (req: NextRequest, { params }: IdParams) => json(shelf(requireUser(req), (await params).id)));
