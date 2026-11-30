import type { NextRequest } from "next/server";
import { readJson, requireUser, route, type IdParams } from "@/server/http";
import { suspendAccount, unsuspendAccount } from "@/server/moderation";

export const runtime = "nodejs";

/** `{ reason? }`: suspends the account (it can't sign in and disappears for others). Administrator only. */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const body = await readJson<{ reason?: unknown }>(req);
  suspendAccount(user, (await params).id, body.reason);
  return new Response(null, { status: 204 });
});

/** Lifts the suspension. */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  unsuspendAccount(requireUser(req), (await params).id);
  return new Response(null, { status: 204 });
});
