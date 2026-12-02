import type { NextRequest } from "next/server";
import { cloudAnswerRequest, cloudPeople, isCloudId } from "@/server/cloud/people";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { answerRequest } from "@/server/people";

export const runtime = "nodejs";

async function answer(req: NextRequest, { params }: IdParams, accept: boolean) {
  const user = requireUser(req);
  const id = (await params).id;
  return json(isCloudId(id) && cloudPeople(user) ? await cloudAnswerRequest(user, id, accept) : answerRequest(user, id, accept));
}

/** Accepts the request of the account `id` to follow you. */
export const POST = route((req: NextRequest, ctx: IdParams) => answer(req, ctx, true));

/** Turns it down (they aren't told). */
export const DELETE = route((req: NextRequest, ctx: IdParams) => answer(req, ctx, false));
