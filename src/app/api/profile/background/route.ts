import type { NextRequest } from "next/server";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";
import { json, readBytes, readJson, requireUser, route } from "@/server/http";
import { removeBackgroundImage, setBackground, setBackgroundColor } from "@/server/profile";
import { LOCAL_IMAGE_MAX_BYTES } from "@/shared/limits";

export const runtime = "nodejs";

/** The background around the card on the profile page. Body: the image (scaled down first; up to 5 MB). */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const bytes = await readBytes(req, LOCAL_IMAGE_MAX_BYTES);
  const background = await setBackground(user, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim());
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(background);
});

/** `{ color }`: #rrggbb, or null for the theme's own. */
export const PATCH = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { color } = await readJson<{ color?: unknown }>(req);
  const background = setBackgroundColor(user, color ?? null);
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(background);
});

/** Removes the image (the color stays). */
export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const background = await removeBackgroundImage(user);
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(background);
});
