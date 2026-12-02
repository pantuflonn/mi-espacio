import { randomId } from "./crypto";
import { db, now } from "./db";
import { HttpError, badRequest, notFound } from "./http";
import { favoriteDoc, personBrief } from "./people";
import { isAdmin, type User } from "./session";
import { blockedBetween, hasBlocked, isSuspended } from "./social";
import type { CommentAnchor, FavoriteCommentDTO, StoryPos } from "@/shared/types";

/**
 * Comments on the documents people put in their Favoritos.
 *
 * They are kept here, in the app's database, and never inside the document: the original file is
 * not changed by reading or commenting, and a comment can't be confused with the owner's own notes
 * in the file. Each comment may point at a fragment (`anchor`: the engine's positions plus the text
 * it covered), which the reading view uses to mark it and to go to it.
 *
 * Who may do what: anyone signed in can read and write comments on a document that is in its
 * owner's Favoritos (the owner chose to show it), and only while it is there. A comment is
 * deleted by its author or by the document's owner. The author is always the signed-in account,
 * never a name sent by the page.
 */

const BODY_MAX = 2000;
const QUOTE_MAX = 300;
const PATH_MAX = 64;
const PER_DOCUMENT_MAX = 2000;

interface Row {
  id: string;
  owner_id: string;
  doc_id: string;
  author_id: string;
  parent_id: string | null;
  body: string;
  anchor: string | null;
  created_at: number;
  deleted_at: number | null;
}

export function cleanBody(raw: unknown): string {
  if (typeof raw !== "string") throw badRequest("Falta el texto del comentario");
  const body = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!body) throw badRequest("El comentario está vacío");
  if (body.length > BODY_MAX) throw badRequest(`El comentario supera los ${BODY_MAX} caracteres`);
  return body;
}

function cleanPos(raw: unknown): StoryPos | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as { story?: unknown; path?: unknown; off?: unknown };
  let story: StoryPos["story"];
  if (p.story === "body") story = "body";
  else if (p.story && typeof p.story === "object" && Number.isInteger((p.story as { part?: unknown }).part) && (p.story as { part: number }).part >= 0) {
    story = { part: (p.story as { part: number }).part };
  } else return null;
  if (!Array.isArray(p.path) || p.path.length === 0 || p.path.length > PATH_MAX || !p.path.every((n) => Number.isInteger(n) && n >= 0)) return null;
  if (!Number.isInteger(p.off) || (p.off as number) < 0) return null;
  return { story, path: p.path as number[], off: p.off as number };
}

/** A fragment from the page, checked field by field; anything malformed means "no fragment". */
export function cleanAnchor(raw: unknown): CommentAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as { start?: unknown; end?: unknown; quote?: unknown };
  const start = cleanPos(a.start);
  const end = cleanPos(a.end);
  if (!start || !end || typeof a.quote !== "string") return null;
  const quote = a.quote.replace(/\s+/g, " ").trim().slice(0, QUOTE_MAX);
  if (!quote) return null;
  return { start, end, quote };
}

function parseAnchor(stored: string | null): CommentAnchor | null {
  if (!stored) return null;
  try {
    return cleanAnchor(JSON.parse(stored));
  } catch {
    return null;
  }
}

function dto(viewer: User, ownerId: string, r: Row, authors: Map<string, FavoriteCommentDTO["author"]>): FavoriteCommentDTO {
  let author = authors.get(r.author_id);
  if (!author) {
    author = personBrief(viewer, r.author_id);
    authors.set(r.author_id, author);
  }
  return {
    id: r.id,
    parentId: r.parent_id,
    author,
    body: r.body,
    anchor: parseAnchor(r.anchor),
    createdAt: r.created_at,
    mine: r.author_id === viewer.id,
    canDelete: r.author_id === viewer.id || ownerId === viewer.id,
  };
}

/** The comments of a document in someone's Favoritos, oldest first (replies follow their thread). */
export function listFavoriteComments(viewer: User, ownerId: string, docId: string): { comments: FavoriteCommentDTO[]; canComment: boolean } {
  const { owner } = favoriteDoc(viewer, ownerId, docId);
  const rows = db()
    .prepare("SELECT * FROM favorite_comments WHERE owner_id = ? AND doc_id = ? AND deleted_at IS NULL ORDER BY created_at, id")
    .all(owner.id, docId) as unknown as Row[];
  const authors = new Map<string, FavoriteCommentDTO["author"]>();
  // Not shown: comments by a suspended account, by someone the owner blocked, or across a block
  // with the reader; and a reply whose thread was deleted or hidden.
  const hiddenAuthor = new Map<string, boolean>();
  const hidden = (authorId: string) => {
    if (authorId === viewer.id) return false;
    let h = hiddenAuthor.get(authorId);
    if (h === undefined) {
      h = isSuspended(authorId) || hasBlocked(owner.id, authorId) || blockedBetween(viewer.id, authorId);
      hiddenAuthor.set(authorId, h);
    }
    return h;
  };
  const shown = rows.filter((r) => !hidden(r.author_id));
  const live = new Set(shown.filter((r) => !r.parent_id).map((r) => r.id));
  return {
    comments: shown.filter((r) => !r.parent_id || live.has(r.parent_id)).map((r) => dto(viewer, owner.id, r, authors)),
    canComment: true,
  };
}

/** A new comment (or a reply, with `parentId`), written by the signed-in account. */
export function addFavoriteComment(viewer: User, ownerId: string, docId: string, input: unknown): FavoriteCommentDTO {
  const { owner } = favoriteDoc(viewer, ownerId, docId);
  const i = (input ?? {}) as { body?: unknown; parentId?: unknown; anchor?: unknown };
  const body = cleanBody(i.body);
  let parentId: string | null = null;
  if (i.parentId !== undefined && i.parentId !== null) {
    if (typeof i.parentId !== "string") throw badRequest("Respuesta inválida");
    const parent = db().prepare("SELECT * FROM favorite_comments WHERE id = ? AND deleted_at IS NULL").get(i.parentId) as Row | undefined;
    if (!parent || parent.doc_id !== docId || parent.owner_id !== owner.id) throw notFound("Ese comentario ya no existe");
    // One level of replies: answering a reply answers its thread.
    parentId = parent.parent_id ?? parent.id;
  }
  const anchor = parentId ? null : cleanAnchor(i.anchor);
  const count = (db().prepare("SELECT COUNT(*) AS n FROM favorite_comments WHERE doc_id = ? AND deleted_at IS NULL").get(docId) as { n: number }).n;
  if (count >= PER_DOCUMENT_MAX) throw new HttpError(429, "too_many_comments", "Este documento llegó al máximo de comentarios");
  const row: Row = {
    id: randomId(12),
    owner_id: owner.id,
    doc_id: docId,
    author_id: viewer.id,
    parent_id: parentId,
    body,
    anchor: anchor ? JSON.stringify(anchor) : null,
    created_at: now(),
    deleted_at: null,
  };
  db()
    .prepare("INSERT INTO favorite_comments (id, owner_id, doc_id, author_id, parent_id, body, anchor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(row.id, row.owner_id, row.doc_id, row.author_id, row.parent_id, row.body, row.anchor, row.created_at);
  return dto(viewer, owner.id, row, new Map());
}

/** Deletes a comment (and the replies of a thread). Its author or the document's owner may. */
export function deleteFavoriteComment(viewer: User, commentId: string): void {
  const r = typeof commentId === "string" ? (db().prepare("SELECT * FROM favorite_comments WHERE id = ? AND deleted_at IS NULL").get(commentId) as Row | undefined) : undefined;
  if (!r) throw notFound("Ese comentario ya no existe");
  if (r.author_id !== viewer.id && r.owner_id !== viewer.id && !isAdmin(viewer)) throw new HttpError(403, "forbidden", "Solo quien lo escribió o el dueño del documento puede borrarlo");
  const t = now();
  db().prepare("UPDATE favorite_comments SET deleted_at = ? WHERE (id = ? OR parent_id = ?) AND deleted_at IS NULL").run(t, r.id, r.id);
}
