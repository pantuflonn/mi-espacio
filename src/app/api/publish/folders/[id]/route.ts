import type { NextRequest } from "next/server";
import { json, readJson, requireUser, route, type IdParams } from "@/server/http";
import { publishFolder, unpublishFolder } from "@/server/published";

export const runtime = "nodejs";

/** `{ name, sort }`: a folder of your PC that your profile shows (or holds a document of Favoritos). */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  return json(await publishFolder(user, (await params).id, await readJson(req)));
});

/** Withdraws the folder and every copy in it. */
export const DELETE = route(async (req: NextRequest, { params }: IdParams) => {
  await unpublishFolder(requireUser(req), (await params).id);
  return new Response(null, { status: 204 });
});
