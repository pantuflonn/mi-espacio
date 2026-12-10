import type { NextRequest } from "next/server";
import { getConnectionDTO } from "@/server/connections/registry";
import { badRequest, json, readJson, requireUser, route, type IdParams } from "@/server/http";
import { setPreference } from "@/server/workspace";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";

export const runtime = "nodejs";

/** `{ show }`: whether a linked Steam or Discord account appears on the public profile. */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const { id } = await params;
  if (id !== "steam" && id !== "discord") throw badRequest("Solo Steam y Discord se muestran en el perfil");
  const { show } = await readJson<{ show?: unknown }>(req);
  if (typeof show !== "boolean") throw badRequest("Falta «show»");
  setPreference(user, `profile.show.${id}`, show ? "1" : "0");
  // The others see it in their PC too (0.4.6).
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(getConnectionDTO(user, id));
});
