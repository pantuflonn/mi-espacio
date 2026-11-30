import type { NextRequest } from "next/server";
import { requireUser, route } from "@/server/http";
import { deleteFavoriteComment } from "@/server/favorite-comments";

export const runtime = "nodejs";

type Params = { params: Promise<{ commentId: string }> };

/** Deletes a comment (and its replies): its author or the document's owner. */
export const DELETE = route(async (req: NextRequest, { params }: Params) => {
  deleteFavoriteComment(requireUser(req), (await params).commentId);
  return new Response(null, { status: 204 });
});
