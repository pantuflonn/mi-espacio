import type { NextRequest } from "next/server";
import { publishSoon } from "@/server/cloud/publish";
import { badRequest, json, readJson, requireUser, route, type IdParams } from "@/server/http";
import { setShelfFolderDocs } from "@/server/people";

export const runtime = "nodejs";

/** `{ docIds }`: which documents of a folder of the Biblioteca are shown; `null`: all of them. */
export const PUT = route(async (req: NextRequest, { params }: IdParams) => {
  const user = requireUser(req);
  const body = (await readJson<{ docIds?: unknown } | null>(req)) ?? {};
  if (!("docIds" in body)) throw badRequest("Falta docIds");
  const shelf = setShelfFolderDocs(user, (await params).id, body.docIds);
  publishSoon(user.id, 300);
  return json(shelf);
});
