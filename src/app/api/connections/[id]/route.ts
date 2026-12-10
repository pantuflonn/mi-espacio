import type { NextRequest } from "next/server";
import { disconnect, getConnectionDTO } from "@/server/connections/registry";
import { json, requireUser, route, type IdParams } from "@/server/http";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest, { params }: IdParams) => json(getConnectionDTO(requireUser(req), (await params).id)));

/** Disconnects the service (Discord also revokes the app's token at Discord). */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const { id } = await params;
  await disconnect(user, id);
  if ((id === "steam" || id === "discord") && cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(getConnectionDTO(user, id));
});
