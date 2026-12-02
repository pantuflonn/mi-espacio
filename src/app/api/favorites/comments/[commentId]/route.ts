import type { NextRequest } from "next/server";
import { deleteCloudComment } from "@/server/cloud/comments";
import { cloudPeople, isCloudId } from "@/server/cloud/people";
import { requireUser, route } from "@/server/http";
import { deleteFavoriteComment } from "@/server/favorite-comments";

export const runtime = "nodejs";

type Params = { params: Promise<{ commentId: string }> };

/** Deletes a comment (and its replies): its author or the document's owner. */
export const DELETE = route(async (req: NextRequest, { params }: Params) => {
  const viewer = requireUser(req);
  const { commentId } = await params;
  // Comments of the cloud have its ids (UUID); those of this PC, the app's.
  if (isCloudId(commentId) && cloudPeople(viewer)) await deleteCloudComment(viewer, commentId);
  else deleteFavoriteComment(viewer, commentId);
  return new Response(null, { status: 204 });
});
