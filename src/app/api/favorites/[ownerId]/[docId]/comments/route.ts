import type { NextRequest } from "next/server";
import { addCloudComment, cloudCommentsTarget, listCloudComments } from "@/server/cloud/comments";
import { json, readJson, requireUser, route } from "@/server/http";
import { addFavoriteComment, listFavoriteComments } from "@/server/favorite-comments";

export const runtime = "nodejs";

type Params = { params: Promise<{ ownerId: string; docId: string }> };

/** The comments of a document in someone's Favoritos (only while it is there). */
export const GET = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { ownerId, docId } = await params;
  // In the cloud (a friend's Favorito, or one's own once published), so comments reach every PC.
  const cloud = cloudCommentsTarget(viewer, ownerId, docId);
  if (cloud) {
    try {
      return json(await listCloudComments(viewer, cloud));
    } catch (e) {
      // One's own Favorito without internet: what this PC has.
      if (ownerId !== viewer.id) throw e;
    }
  }
  return json({ ...listFavoriteComments(viewer, ownerId, docId), me: viewer.id });
});

/** `{ body, anchor?, parentId? }`: a new comment or reply, signed by the signed-in account. */
export const POST = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { ownerId, docId } = await params;
  const cloud = cloudCommentsTarget(viewer, ownerId, docId);
  if (cloud) return json(await addCloudComment(viewer, cloud, await readJson(req)), { status: 201 });
  return json(addFavoriteComment(viewer, ownerId, docId, await readJson(req)), { status: 201 });
});
