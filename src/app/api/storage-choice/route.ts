import type { NextRequest } from "next/server";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { grantInfo } from "@/server/google/oauth";
import { HttpError, badRequest, json, readJson, requireUser, route } from "@/server/http";
import { storageWhere, writeStorageWhere } from "@/server/storage-choice";

export const runtime = "nodejs";

/** Something kept by the server for this account: a library in Drive, or copies shown on the profile. */
function hasLibrary(userId: string): boolean {
  return !!db().prepare("SELECT 1 FROM folders WHERE user_id = ? AND deleted_at IS NULL LIMIT 1").get(userId);
}

/** Online: where your documents are kept (`device`: a folder of your computer; `drive`: your Google Drive). */
export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  return json({ mode: config.storageMode, where: storageWhere(user.id), canChange: !hasLibrary(user.id) });
});

/**
 * `{ where }`: chooses it. It can change later only while the server keeps nothing for the account
 * (documents don't move by themselves between your computer and Drive). Choosing Drive returns the
 * address that asks Google for the Drive permission, if it isn't given yet.
 */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  if (config.storageMode !== "online") throw new HttpError(409, "not_online", "En esta instalación no hay que elegir dónde guardar");
  const { where } = await readJson<{ where?: unknown }>(req);
  if (where !== "device" && where !== "drive") throw badRequest("Elegí «Esta PC» o «Google Drive»");
  const current = storageWhere(user.id);
  if (current && current !== where && hasLibrary(user.id)) {
    throw new HttpError(
      409,
      "has_library",
      current === "drive"
        ? "Ya tenés documentos en Google Drive. Para pasarte a tu PC, primero descargalos y borrá tus carpetas de la app."
        : "Tu perfil muestra carpetas o documentos de tu PC. Dejá de mostrarlos para poder cambiar.",
    );
  }
  writeStorageWhere(user.id, where);
  const next = where === "drive" && !grantInfo(user.id, "drive").connected ? `/api/auth/google/start?kind=drive&returnTo=${encodeURIComponent("/")}` : null;
  return json({ where, next });
});
