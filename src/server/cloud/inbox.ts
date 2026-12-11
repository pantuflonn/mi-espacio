import type { User } from "../session";
import { getPreference, setPreference } from "../workspace";
import type { InboxDTO, InboxItemDTO } from "@/shared/types";
import { cloudPeople, cloudPicture } from "./people";
import { cloudRequest } from "./request";
import { cloudSession } from "./session";

/**
 * The inbox (the bell at the top right): who started following you, who asked to, who commented on
 * a document you show and who answered one of your comments on someone else's. Nothing new is kept
 * in the cloud for it: it is read from the same tables the profile already uses (follows,
 * follow_requests, doc_comments), with the same Row Level Security, so a block or a suspended
 * account just doesn't show. What was already seen is kept on this PC (preference `inbox.seen`).
 */

const PER_KIND = 30;
const MAX_ITEMS = 60;
const MY_COMMENTS = 200;
const PERSON = "id,username,display_name,avatar_url,avatar_key";

interface PersonRow {
  id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  avatar_key: string | null;
}

interface CommentRow {
  id: string;
  doc_id: string;
  parent_id: string | null;
  body: string;
  created_at: string;
  author: PersonRow | null;
  doc: { owner_id: string; local_id: string | null; title: string | null } | null;
}

const COMMENT = `id,doc_id,parent_id,body,created_at,author:profiles!doc_comments_author_id_fkey(${PERSON})`;

function person(p: PersonRow): InboxItemDTO["person"] {
  return { id: p.id, name: p.display_name || p.username, username: p.username, avatarUrl: cloudPicture(p) };
}

function at(s: string): number {
  return Date.parse(s) || 0;
}

/** A short piece of the comment, on one line. */
function excerpt(body: string): string {
  const one = body.replace(/\s+/g, " ").trim();
  return one.length > 120 ? `${one.slice(0, 117)}…` : one;
}

export function inboxSeenAt(user: User): number {
  return Number(getPreference(user, "inbox.seen")) || 0;
}

export async function cloudInbox(user: User): Promise<InboxDTO> {
  const seenAt = inboxSeenAt(user);
  if (!cloudPeople(user)) return { available: false, items: [], seenAt, unread: 0 };
  const { token, uid } = await cloudSession(user);
  const [follows, requests, onMine, myComments] = await Promise.all([
    cloudRequest<{ created_at: string; p: PersonRow | null }[]>(
      `/rest/v1/follows?select=created_at,p:profiles!follows_follower_id_fkey(${PERSON})&followee_id=eq.${uid}&order=created_at.desc&limit=${PER_KIND}`,
      { token },
    ),
    cloudRequest<{ created_at: string; p: PersonRow | null }[]>(
      `/rest/v1/follow_requests?select=created_at,p:profiles!follow_requests_requester_id_fkey(${PERSON})&target_id=eq.${uid}&order=created_at.desc&limit=${PER_KIND}`,
      { token },
    ),
    // Comments by others on the documents you show.
    cloudRequest<CommentRow[]>(
      `/rest/v1/doc_comments?select=${COMMENT},doc:published_docs!inner(owner_id,local_id,title)&doc.owner_id=eq.${uid}&author_id=neq.${uid}&deleted_at=is.null&order=created_at.desc&limit=${PER_KIND}`,
      { token },
    ),
    cloudRequest<{ id: string }[]>(`/rest/v1/doc_comments?select=id&author_id=eq.${uid}&deleted_at=is.null&order=created_at.desc&limit=${MY_COMMENTS}`, { token }),
  ]);
  // Answers by others to your comments (on your documents or on someone else's).
  const replies = myComments.length
    ? await cloudRequest<CommentRow[]>(
        `/rest/v1/doc_comments?select=${COMMENT},doc:published_docs(owner_id,local_id,title)&parent_id=in.(${myComments.map((c) => c.id).join(",")})&author_id=neq.${uid}&deleted_at=is.null&order=created_at.desc&limit=${PER_KIND}`,
        { token },
      )
    : [];

  const items: InboxItemDTO[] = [];
  for (const r of follows) if (r.p) items.push({ id: `f:${r.p.id}`, kind: "follow", at: at(r.created_at), person: person(r.p), href: `/perfil/${r.p.id}` });
  for (const r of requests) if (r.p) items.push({ id: `r:${r.p.id}`, kind: "request", at: at(r.created_at), person: person(r.p), href: `/perfil/${r.p.id}` });
  const seen = new Set<string>();
  const comment = (r: CommentRow, kind: "comment" | "reply") => {
    if (!r.author || !r.doc || seen.has(r.id)) return;
    seen.add(r.id);
    // Your own document opens with its id on this PC; someone else's with the cloud ids.
    const mine = r.doc.owner_id === uid;
    if (mine && !r.doc.local_id) return;
    const href = mine ? `/perfil/${user.id}/leer/${encodeURIComponent(r.doc.local_id!)}` : `/perfil/${r.doc.owner_id}/leer/${r.doc_id}`;
    items.push({ id: `c:${r.id}`, kind, at: at(r.created_at), person: person(r.author), href, docTitle: r.doc.title || "Sin título", text: excerpt(r.body) });
  };
  for (const r of replies) comment(r, "reply");
  for (const r of onMine) comment(r, "comment");
  items.sort((a, b) => b.at - a.at);
  const list = items.slice(0, MAX_ITEMS);
  return { available: true, items: list, seenAt, unread: list.filter((i) => i.at > seenAt).length };
}

/** Everything up to now counts as seen (on this PC). */
export function markInboxSeen(user: User, upTo: number): number {
  // The newest notice's time comes from the cloud's clock, which may be a little ahead of this PC's.
  const now = Date.now();
  const value = Math.max(inboxSeenAt(user), Number.isFinite(upTo) && upTo > 0 ? Math.min(upTo, now + 86_400_000) : now);
  setPreference(user, "inbox.seen", String(value));
  return value;
}
