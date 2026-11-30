import type { NextRequest } from "next/server";
import { json, readBytes, requireUser, route } from "@/server/http";
import { avatarContent, removeAvatar, setAvatar } from "@/server/profile";

export const runtime = "nodejs";

export const GET = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const { bytes, mime } = await avatarContent(user);
  return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
});

export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const bytes = await readBytes(req, 4 * 1024 * 1024);
  return json(await setAvatar(user, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim()));
});

export const DELETE = route(async (req: NextRequest) => json(await removeAvatar(requireUser(req))));
