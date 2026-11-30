import type { NextRequest } from "next/server";
import { badRequest, HttpError, json, requireUser, route } from "@/server/http";
import { cleanFamily, systemFontFiles, systemFontsAvailable } from "@/server/system-fonts";

export const runtime = "nodejs";

/**
 * GET /api/fonts?family=Calibri: the files of a font installed on this PC, in base64, for the
 * editor's `font.add` (src/client/editor/systemFonts.ts). Local mode only, and only for this app's
 * own pages; `files` is empty when the family isn't installed.
 */
export const GET = route(async (req: NextRequest) => {
  requireUser(req);
  if (!systemFontsAvailable()) throw new HttpError(404, "unavailable", "Las fuentes de la PC solo se usan en la versión local");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") throw new HttpError(403, "bad_origin", "Origen no permitido");
  const family = cleanFamily(req.nextUrl.searchParams.get("family"));
  if (!family) throw badRequest("Falta el nombre de la fuente");
  const files = systemFontFiles(family).map((f) => ({ name: f.name, data: f.bytes.toString("base64") }));
  return json({ family, files });
});
