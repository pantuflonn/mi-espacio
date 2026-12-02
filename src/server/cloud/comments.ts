import { db } from "../db";
import { HttpError, badRequest, notFound } from "../http";
import type { User } from "../session";
import { cleanAnchor, cleanBody } from "../favorite-comments";
import type { CommentAnchor, FavoriteCommentDTO } from "@/shared/types";
import { cloudPeople, cloudPicture, isCloudId } from "./people";
import { cloudRequest } from "./request";
import { cloudSession } from "./session";

/**
 * Comments on the documents people show (Favoritos and shown folders), in the cloud (doc_comments):
 * so a friend's comment, written from their PC, reaches the owner's and everyone else's. The
 * database decides who reads and who writes (only while the document is shown; not across a block;
 * not a suspended account);
 * here they are put in the shape the reading view already uses.
 */

interface Row {
  id: string;
  doc_id: string;
  author_id: string;
  parent_id: string | null;
  body: string;
  anchor: CommentAnchor | null;
  created_at: string;
  author: { id: string; username: string; display_name: string | null; avatar_url: string | null; avatar_key: string | null } | null;
}

const SELECT = "id,doc_id,author_id,parent_id,body,anchor,created_at,author:profiles!doc_comments_author_id_fkey(id,username,display_name,avatar_url,avatar_key)";

/**
 * Which document in the cloud the reading view is about: someone's from the cloud (cloud ids), or
 * one's own Favorito (local ids) once the PC published it. Null: the comments of this PC.
 */
export function cloudCommentsTarget(viewer: User, ownerId: string, docId: string): { owner: string; doc: string } | null {
  if (!cloudPeople(viewer)) return null;
  if (isCloudId(ownerId)) {
    if (!isCloudId(docId)) throw notFound("Ese documento ya no está en sus Favoritos");
    return { owner: ownerId, doc: docId };
  }
  if (ownerId !== viewer.id) return null;
  const r = db().prepare("SELECT cloud_id FROM cloud_published WHERE user_id = ? AND kind = 'doc' AND local_id = ?").get(viewer.id, docId) as { cloud_id: string } | undefined;
  const c = db().prepare("SELECT account_id FROM connections WHERE user_id = ? AND provider = 'miiseik'").get(viewer.id) as { account_id: string } | undefined;
  return r && c ? { owner: c.account_id, doc: r.cloud_id } : null;
}

function dto(r: Row, me: string, owner: string): FavoriteCommentDTO {
  const a = r.author;
  return {
    id: r.id,
    parentId: r.parent_id,
    author: { id: r.author_id, name: a?.display_name || a?.username || "Alguien", avatarUrl: a ? cloudPicture(a) : null },
    body: r.body,
    anchor: r.parent_id ? null : cleanAnchor(r.anchor),
    createdAt: Date.parse(r.created_at) || Date.now(),
    mine: r.author_id === me,
    canDelete: r.author_id === me || owner === me,
  };
}

/** Whether the viewer sees the document (the database answers), and whether it is in Favoritos. */
async function docState(token: string, t: { owner: string; doc: string }): Promise<{ favorite: boolean } | null> {
  const rows = await cloudRequest<{ showcase_position: number | null }[]>(`/rest/v1/published_docs?owner_id=eq.${t.owner}&id=eq.${t.doc}&select=showcase_position`, { token });
  return rows[0] ? { favorite: rows[0].showcase_position !== null } : null;
}

export async function listCloudComments(viewer: User, t: { owner: string; doc: string }): Promise<{ comments: FavoriteCommentDTO[]; canComment: boolean; me: string }> {
  const { token, uid } = await cloudSession(viewer);
  const state = await docState(token, t);
  if (!state) throw notFound("Ese documento ya no está en su perfil");
  const rows = await cloudRequest<Row[]>(`/rest/v1/doc_comments?doc_id=eq.${t.doc}&deleted_at=is.null&select=${SELECT}&order=created_at,id`, { token });
  // Not shown: comments whose author the viewer can't see (suspended, a block), and replies whose thread went.
  const shown = rows.filter((r) => r.author || r.author_id === uid);
  const live = new Set(shown.filter((r) => !r.parent_id).map((r) => r.id));
  return { comments: shown.filter((r) => !r.parent_id || live.has(r.parent_id)).map((r) => dto(r, uid, t.owner)), canComment: true, me: uid };
}

export async function addCloudComment(viewer: User, t: { owner: string; doc: string }, input: unknown): Promise<FavoriteCommentDTO> {
  const { token, uid } = await cloudSession(viewer);
  const i = (input ?? {}) as { body?: unknown; parentId?: unknown; anchor?: unknown };
  const body = cleanBody(i.body);
  let parentId: string | null = null;
  if (i.parentId !== undefined && i.parentId !== null) {
    if (typeof i.parentId !== "string" || !isCloudId(i.parentId)) throw badRequest("Respuesta inválida");
    const parent = await cloudRequest<{ id: string; parent_id: string | null }[]>(`/rest/v1/doc_comments?id=eq.${i.parentId}&doc_id=eq.${t.doc}&deleted_at=is.null&select=id,parent_id`, { token });
    if (!parent[0]) throw notFound("Ese comentario ya no existe");
    // One level of replies: answering a reply answers its thread.
    parentId = parent[0].parent_id ?? parent[0].id;
  }
  const anchor = parentId ? null : cleanAnchor(i.anchor);
  try {
    const rows = await cloudRequest<Row[]>(`/rest/v1/doc_comments?select=${SELECT}`, {
      method: "POST",
      token,
      body: { doc_id: t.doc, author_id: uid, parent_id: parentId, body, anchor },
      prefer: "return=representation",
    });
    if (!rows[0]) throw new HttpError(503, "cloud_error", "Lo social no devolvió el comentario.");
    return dto(rows[0], uid, t.owner);
  } catch (e) {
    if (e instanceof HttpError && e.status === 403) throw new HttpError(403, "cannot_comment", "No podés comentar este documento (ya no está en su perfil, o no lo ves).");
    throw e;
  }
}

/** Deletes a comment of the cloud (its author, the document's owner or the administrator). */
export async function deleteCloudComment(viewer: User, commentId: string): Promise<void> {
  if (!isCloudId(commentId)) throw notFound("Ese comentario ya no existe");
  const { token } = await cloudSession(viewer);
  const rows = await cloudRequest<{ id: string }[]>(`/rest/v1/doc_comments?id=eq.${commentId}&deleted_at=is.null&select=id`, {
    method: "PATCH",
    token,
    body: { deleted_at: new Date().toISOString() },
    prefer: "return=representation",
  });
  if (!rows.length) throw new HttpError(403, "cannot_delete", "Ese comentario no lo podés borrar (o ya no existe).");
}
