import type { NextRequest } from "next/server";
import { json, readBytes, readJson, requireUser, route } from "@/server/http";
import { removeBannerImage, setBanner, setBannerColor } from "@/server/profile";

export const runtime = "nodejs";

/** Body: the image (the browser scales it down first). */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const bytes = await readBytes(req, 8 * 1024 * 1024);
  return json(await setBanner(user, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim()));
});

/** `{ color }`: #rrggbb, or null for the app's own. */
export const PATCH = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { color } = await readJson<{ color?: unknown }>(req);
  return json(setBannerColor(user, color ?? null));
});

/** Removes the image (the color stays). */
export const DELETE = route(async (req: NextRequest) => json(await removeBannerImage(requireUser(req))));
