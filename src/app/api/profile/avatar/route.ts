import type { NextRequest } from "next/server";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";
import { json, readBytes, requireUser, route } from "@/server/http";
import { avatarContent, removeAvatar, setAvatar } from "@/server/profile";
import { LOCAL_IMAGE_MAX_BYTES } from "@/shared/limits";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { bytes, mime } = await avatarContent(user);
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
});

/** The photo (up to 5 MB: it is seen from every PC). With the Google account it goes to the cloud too. */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const bytes = await readBytes(req, LOCAL_IMAGE_MAX_BYTES);
  const profile = await setAvatar(user, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim());
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(profile);
});

export const DELETE = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const profile = await removeAvatar(user);
  if (cloudPeople(user)) await pushCloudProfileOrLater(user);
  return json(profile);
});
