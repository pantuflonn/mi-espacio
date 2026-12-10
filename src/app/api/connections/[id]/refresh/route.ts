import type { NextRequest } from "next/server";
import { getConnectionDTO, refresh } from "@/server/connections/registry";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";

export const runtime = "nodejs";

/** Reads the linked account again (its name or photo changed at the service). */
export const POST = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const { id } = await params;
  await refresh(user, id);
  if ((id === "steam" || id === "discord") && cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(getConnectionDTO(user, id));
});
