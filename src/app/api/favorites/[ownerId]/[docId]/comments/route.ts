import type { NextRequest } from "next/server";
import { json, readJson, requireUser, route } from "@/server/http";
import { addFavoriteComment, listFavoriteComments } from "@/server/favorite-comments";

export const runtime = "nodejs";

type Params = { params: Promise<{ ownerId: string; docId: string }> };

/** The comments of a document in someone's Favoritos (only while it is there). */
export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { ownerId, docId } = await params;
  return json({ ...listFavoriteComments(viewer, ownerId, docId), me: viewer.id });
});

/** `{ body, anchor?, parentId? }`: a new comment or reply, signed by the signed-in account. */
export const POST = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { ownerId, docId } = await params;
  return json(addFavoriteComment(viewer, ownerId, docId, await readJson(req)), { status: 201 });
});
