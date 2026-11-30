import type { NextRequest } from "next/server";
import { getConnectionDTO, refresh } from "@/server/connections/registry";
import { json, requireUser, route, type IdParams } from "@/server/http";

export const runtime = "nodejs";

/** Reads the linked account again (its name or photo changed at the service). */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const { id } = await params;
  await refresh(user, id);
  return json(getConnectionDTO(user, id));
});
