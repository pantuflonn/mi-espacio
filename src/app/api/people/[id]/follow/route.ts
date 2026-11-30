import type { NextRequest } from "next/server";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { follow, unfollow } from "@/server/people";

export const runtime = "nodejs";

export const POST = route(async (req: NextRequest, { params }: IdParams) => json(follow(requireUser(req), (await params).id)));
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => json(unfollow(requireUser(req), (await params).id)));
