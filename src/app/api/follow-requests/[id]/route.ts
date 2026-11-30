import type { NextRequest } from "next/server";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { answerRequest } from "@/server/people";

export const runtime = "nodejs";

/** Accepts the request of the account `id` to follow you. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => json(answerRequest(requireUser(req), (await params).id, true)));

/** Turns it down (they aren't told). */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => json(answerRequest(requireUser(req), (await params).id, false)));
