import type { NextRequest } from "next/server";
import { json, readBytes, requireUser, route, type IdParams } from "@/server/http";
import { publishCover } from "@/server/published";

export const runtime = "nodejs";

export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const bytes = await readBytes(req, 8 * 1024 * 1024);
  await publishCover(user, "document", (await params).id, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim());
  return json({ ok: true });
});

export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  await publishCover(requireUser(req), "document", (await params).id, null, "");
  return json({ ok: true });
});
