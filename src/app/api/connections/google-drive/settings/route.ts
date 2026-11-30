import type { NextRequest } from "next/server";
import { getConnectionDTO } from "@/server/connections/registry";
import { badRequest, json, readJson, requireUser, route } from "@/server/http";
import { setSaveAll } from "@/server/mirror";

export const runtime = "nodejs";

/** `{ saveAll }`: «Guardar todos los documentos también en Drive», on or off. */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { saveAll } = await readJson<{ saveAll?: unknown }>(req);
  if (typeof saveAll !== "boolean") throw badRequest("Falta «saveAll»");
  setSaveAll(user, saveAll);
  return json(getConnectionDTO(user, "google-drive"));
});
