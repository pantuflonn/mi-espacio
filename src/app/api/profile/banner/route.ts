import type { NextRequest } from "next/server";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";
import { json, readBytes, readJson, requireUser, route } from "@/server/http";
import { removeBannerImage, setBanner, setBannerColor } from "@/server/profile";
import { LOCAL_IMAGE_MAX_BYTES } from "@/shared/limits";

export const runtime = "nodejs";

/** Body: the image (the browser scales it down first; up to 5 MB, it is seen from every PC). */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const bytes = await readBytes(req, LOCAL_IMAGE_MAX_BYTES);
  const banner = await setBanner(user, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim());
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(banner);
});

/** `{ color }`: #rrggbb, or null for the app's own. */
export const PATCH = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { color } = await readJson<{ color?: unknown }>(req);
  const banner = setBannerColor(user, color ?? null);
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(banner);
});

/** Removes the image (the color stays). */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const banner = await removeBannerImage(user);
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(banner);
});
