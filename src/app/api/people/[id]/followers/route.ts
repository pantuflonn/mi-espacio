import type { NextRequest } from "next/server";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { followList } from "@/server/people";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => json(followList(requireUser(req), (await params).id, "followers")));
