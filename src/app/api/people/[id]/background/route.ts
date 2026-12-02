import type { NextRequest } from "next/server";
import { cloudProfileImage } from "@/server/cloud/files";
import { cloudPeople, isCloudId } from "@/server/cloud/people";
import { bytesResponse, requireUser, route, type IdParams } from "@/server/http";
import { backgroundImageOf } from "@/server/people";

export const runtime = "nodejs";

/**
 * The image of someone's profile background (the address changes with every new one, so it can be
 * cached). Someone from the cloud: `?f=` names the version; this PC keeps a copy after the first time.
 */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const viewer = requireUser(req);
  const id = (await params).id;
  const cloud = isCloudId(id) && cloudPeople(viewer);
  const { bytes, mime } = cloud ? await cloudProfileImage(viewer, id, "background", req.nextUrl.searchParams.get("f") ?? "") : await backgroundImageOf(viewer, id);
  // A video is answered by parts (Range), so it can loop and seek.
  return bytesResponse(req, bytes, {
    "Content-Type": mime,
    "Cache-Control": cloud ? "private, max-age=31536000, immutable" : "private, max-age=86400",
    "X-Content-Type-Options": "nosniff",
  });
});
