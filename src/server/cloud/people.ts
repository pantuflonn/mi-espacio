import { getConnection } from "../connections/store";
import { db } from "../db";
import { HttpError, badRequest, notFound } from "../http";
import { REPORT_REASONS } from "../moderation";
import { avatarContent, backgroundContent, bannerContent, profileOf } from "../profile";
import type { User } from "../session";
import { isPrivate } from "../social";
import { getPreference, setPreference } from "../workspace";
import { mimeFor } from "../formats";
import type { FollowRequestDTO, PersonDTO, PublicProfileDTO, ShelfDTO, ShowcaseItemDTO } from "@/shared/types";
import { PROFILE_FILE_MAX_BYTES } from "@/shared/limits";
import { cloudEnabled } from "./config";
import { CLOUD_PROVIDER } from "./gate";
import { type ProfilePart, cloudShownFile, deleteCloudFile, fileName, uploadProfileImage } from "./files";
import { MAX_DOC_BYTES } from "./publish";
import { cloudLinkedAccounts, pushLinkedAccounts } from "./linked";
import { CloudError, cloudRequest } from "./request";
import { cloudSession } from "./session";

/**
 * People in the cloud (desktop app, once the person entered with Google): finding someone by name
 * or @username, their profile, following (or asking to, if it's private), the requests to follow
 * you, followers and following, blocking and reporting. Everyone with Miiseik is there, on any PC;
 * the database's Row Level Security decides who sees what (supabase/migrations), with the same
 * rules as social.ts. Ids in the cloud are UUIDs; local ids never are, so routes tell them apart.
 *
 * The photo, banner and background chosen in Miiseik live in R2 (files.ts); without a photo of
 * their own, a person shows their Google account's (the database sets it). Favoritos and the
 * folders shown go up from their PC (publish.ts); Steam and Discord too (linked.ts).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERSON = "id,username,display_name,avatar_url,avatar_key,private";
const LIST_MAX = 300;

interface ProfileRow {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  avatar_key?: string | null;
  private: boolean;
  created_at?: string;
  banner_key?: string | null;
  banner_color?: string | null;
  background_key?: string | null;
  background_color?: string | null;
}

/** Whether a banner or background key names a video (its extension says so). */
function isVideoKey(key: string | null | undefined): boolean {
  return /\.(mp4|webm)$/.test(fileName(key) ?? "");
}

/** Someone's photo, banner or background from the cloud, through this PC's server (which keeps a copy). */
function imageUrl(owner: string, part: ProfilePart, key: string | null | undefined): string | null {
  const name = fileName(key);
  return name ? `/api/people/${owner}/${part}?f=${encodeURIComponent(name)}` : null;
}

/** Someone's photo as the app shows it: their own (from the cloud) or else Google's. */
export function cloudPicture(p: { id: string; avatar_key?: string | null; avatar_url: string | null }): string | null {
  return imageUrl(p.id, "avatar", p.avatar_key) ?? avatar(p.avatar_url);
}

export function isCloudId(id: string): boolean {
  return UUID.test(id);
}

/** Whether people, follows and search come from the cloud for this person (they entered with Google). */
export function cloudPeople(user: Pick<User, "id">): boolean {
  return cloudEnabled() && !!getConnection(user.id, CLOUD_PROVIDER);
}

/** Google's photo, the only one the cloud has for now (and the only host the page may load it from). */
function avatar(url: string | null): string | null {
  return url && url.startsWith("https://lh3.googleusercontent.com/") ? url : null;
}

interface Relations {
  iFollow: Set<string>;
  followsMe: Set<string>;
  requested: Set<string>;
  requestsMe: Set<string>;
  blocked: Set<string>;
}

/** How the viewer relates to each of these people (asked in pieces: the ids travel in the address). */
async function relations(token: string, me: string, ids: string[]): Promise<Relations> {
  const r: Relations = { iFollow: new Set(), followsMe: new Set(), requested: new Set(), requestsMe: new Set(), blocked: new Set() };
  const others = [...new Set(ids.filter((id) => id !== me && UUID.test(id)))];
  for (let i = 0; i < others.length; i += 80) {
    const list = `(${others.slice(i, i + 80).join(",")})`;
    const [follows, requests, blocks] = await Promise.all([
      cloudRequest<{ follower_id: string; followee_id: string }[]>(
        `/rest/v1/follows?select=follower_id,followee_id&or=(and(follower_id.eq.${me},followee_id.in.${list}),and(followee_id.eq.${me},follower_id.in.${list}))`,
        { token },
      ),
      cloudRequest<{ requester_id: string; target_id: string }[]>(
        `/rest/v1/follow_requests?select=requester_id,target_id&or=(and(requester_id.eq.${me},target_id.in.${list}),and(target_id.eq.${me},requester_id.in.${list}))`,
        { token },
      ),
      cloudRequest<{ blocked_id: string }[]>(`/rest/v1/blocks?select=blocked_id&blocker_id=eq.${me}&blocked_id=in.${list}`, { token }),
    ]);
    for (const f of follows) (f.follower_id === me ? r.iFollow.add(f.followee_id) : r.followsMe.add(f.follower_id));
    for (const q of requests) (q.requester_id === me ? r.requested.add(q.target_id) : r.requestsMe.add(q.requester_id));
    for (const b of blocks) r.blocked.add(b.blocked_id);
  }
  return r;
}

function personOf(p: ProfileRow, me: string, rel: Relations): PersonDTO {
  return {
    id: p.id,
    username: p.username,
    displayName: p.display_name || p.username,
    avatarUrl: imageUrl(p.id, "avatar", p.avatar_key) ?? avatar(p.avatar_url),
    isMe: p.id === me,
    iFollow: rel.iFollow.has(p.id),
    private: p.private,
    requested: rel.requested.has(p.id),
  };
}

async function people(token: string, me: string, rows: (ProfileRow | null)[]): Promise<PersonDTO[]> {
  const list = rows.filter((p): p is ProfileRow => !!p);
  const rel = await relations(token, me, list.map((p) => p.id));
  return list.map((p) => personOf(p, me, rel));
}

function requireCloudId(id: string) {
  if (!UUID.test(id)) throw notFound("Esa persona no existe");
}

/** For PostgREST's ilike inside or=(…): no reserved characters; a space or a dot match anything there. */
function pattern(raw: string): string | null {
  const term = raw
    .normalize("NFC")
    .trim()
    .replace(/^@+/, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}._\s-]/gu, "")
    .replace(/\./g, "_")
    .replace(/\s+/g, "*")
    .slice(0, 60);
  return term.replace(/[*_-]/g, "").length ? `*${term}*` : null;
}

/** Everyone with Miiseik whose name or @username matches (the database leaves out suspended accounts and blocks). */
export async function searchCloudPeople(user: User, raw: string): Promise<PersonDTO[]> {
  const like = pattern(raw);
  if (!like) return [];
  const { token, uid } = await cloudSession(user);
  const value = encodeURIComponent(like);
  const rows = await cloudRequest<ProfileRow[]>(`/rest/v1/profiles?select=${PERSON}&or=(username.ilike.${value},display_name.ilike.${value})&limit=40`, { token });
  const q = raw.trim().replace(/^@+/, "").toLowerCase();
  const rank = (p: ProfileRow) => (p.username === q ? 0 : p.username.startsWith(q) || p.display_name.toLowerCase().startsWith(q) ? 1 : 2);
  rows.sort((a, b) => rank(a) - rank(b) || (a.display_name || a.username).localeCompare(b.display_name || b.username, "es"));
  return people(token, uid, rows.slice(0, 30));
}

async function counts(token: string, id: string): Promise<{ followers: number; following: number }> {
  const rows = await cloudRequest<{ followers: number; following: number }[]>("/rest/v1/rpc/follow_counts", { method: "POST", token, body: { p_user: id } });
  return { followers: rows?.[0]?.followers ?? 0, following: rows?.[0]?.following ?? 0 };
}

async function pendingRequests(token: string, me: string): Promise<number> {
  return (await cloudRequest<unknown[]>(`/rest/v1/follow_requests?select=requester_id&target_id=eq.${me}&limit=500`, { token })).length;
}

/** Someone's profile, as the viewer may see it. */
export async function cloudPublicProfile(user: User, id: string): Promise<PublicProfileDTO> {
  requireCloudId(id);
  const { token, uid } = await cloudSession(user);
  const [rows, n, details] = await Promise.all([
    cloudRequest<ProfileRow[]>(`/rest/v1/profiles?select=${PERSON},created_at,banner_key,banner_color,background_key,background_color&id=eq.${id}`, { token }),
    counts(token, id),
    cloudRequest<{ bio: string }[]>(`/rest/v1/profile_details?select=bio&user_id=eq.${id}`, { token }),
  ]);
  const p = rows[0];
  if (!p) throw notFound("Este perfil no está disponible");
  const me = p.id === uid;
  const rel = await relations(token, uid, [p.id]);
  const iFollow = rel.iFollow.has(p.id);
  const blockedByMe = rel.blocked.has(p.id);
  const canSee = me || (!blockedByMe && (!p.private || iFollow));
  return {
    id: p.id,
    username: p.username,
    displayName: p.display_name || p.username,
    avatarUrl: imageUrl(p.id, "avatar", p.avatar_key) ?? avatar(p.avatar_url),
    bannerUrl: imageUrl(p.id, "banner", p.banner_key),
    bannerColor: p.banner_color ?? null,
    bannerVideo: isVideoKey(p.banner_key),
    backgroundUrl: imageUrl(p.id, "background", p.background_key),
    backgroundColor: p.background_color ?? null,
    backgroundVideo: isVideoKey(p.background_key),
    bio: canSee ? (details[0]?.bio ?? "") : "",
    memberSince: Date.parse(p.created_at ?? "") || Date.now(),
    ...n,
    isMe: me,
    iFollow,
    followsMe: rel.followsMe.has(p.id),
    private: p.private,
    canSee,
    requested: rel.requested.has(p.id),
    requestsMe: rel.requestsMe.has(p.id),
    blockedByMe,
    pendingRequests: me ? await pendingRequests(token, uid) : 0,
    connections: canSee ? await cloudLinkedAccounts(token, p.id) : [],
    showcase: canSee ? await cloudShowcase(token, p.id) : [],
  };
}

// ---------- what someone shows: Favoritos and folders (published by their PC; cloud/publish.ts) ----------

interface PubDoc {
  id: string;
  folder_id: string | null;
  showcase_position: number | null;
  title: string;
  ext: string;
  content_key: string | null;
  cover_key: string | null;
  content_updated_at: string;
}

const PUB_DOC = "id,folder_id,showcase_position,title,ext,content_key,cover_key,content_updated_at";
const fileOf = (key: string | null) => key?.split("/").pop() ?? null;
const when = (iso: string) => Date.parse(iso) || Date.now();

function shownDocCover(owner: string, d: Pick<PubDoc, "id" | "cover_key">): string | null {
  const f = fileOf(d.cover_key);
  return f ? `/api/people/${owner}/showcase/${d.id}/cover?f=${encodeURIComponent(f)}` : null;
}

function showcaseItemOf(owner: string, d: PubDoc): ShowcaseItemDTO {
  return { id: d.id, title: d.title, ext: d.ext, hasCover: !!d.cover_key, coverUrl: shownDocCover(owner, d), updatedAt: when(d.content_updated_at) };
}

async function cloudShowcase(token: string, owner: string): Promise<ShowcaseItemDTO[]> {
  const rows = await cloudRequest<PubDoc[]>(`/rest/v1/published_docs?owner_id=eq.${owner}&showcase_position=not.is.null&select=${PUB_DOC}&order=showcase_position`, { token }).catch(
    () => [] as PubDoc[],
  );
  return rows.map((d) => showcaseItemOf(owner, d));
}

/** The folders someone shows on their profile and their documents (the database decides if the viewer sees them). */
export async function cloudShelf(user: User, owner: string): Promise<ShelfDTO> {
  requireCloudId(owner);
  const { token } = await cloudSession(user);
  const [folders, docs] = await Promise.all([
    cloudRequest<{ id: string; name: string; cover_key: string | null }[]>(`/rest/v1/published_folders?owner_id=eq.${owner}&select=id,name,cover_key&order=position,created_at`, { token }),
    cloudRequest<PubDoc[]>(`/rest/v1/published_docs?owner_id=eq.${owner}&folder_id=not.is.null&select=${PUB_DOC}&order=created_at`, { token }),
  ]);
  const names = new Map(folders.map((f) => [f.id, f.name]));
  return {
    folders: folders.map((f) => {
      const cover = fileOf(f.cover_key);
      return {
        id: f.id,
        name: f.name,
        coverUrl: cover ? `/api/people/${owner}/folders/${f.id}/cover?f=${encodeURIComponent(cover)}` : null,
        documents: docs
          .filter((d) => d.folder_id === f.id)
          .map((d) => ({ id: d.id, title: d.title, ext: d.ext, folderId: f.id, folderName: names.get(f.id) ?? "", coverUrl: shownDocCover(owner, d), updatedAt: when(d.content_updated_at) })),
      };
    }),
  };
}

async function shownDoc(user: User, owner: string, docId: string): Promise<{ token: string; doc: PubDoc }> {
  requireCloudId(owner);
  requireCloudId(docId);
  const { token } = await cloudSession(user);
  const rows = await cloudRequest<PubDoc[]>(`/rest/v1/published_docs?owner_id=eq.${owner}&id=eq.${docId}&select=${PUB_DOC}`, { token });
  if (!rows[0]) throw notFound("Ese documento ya no está en su perfil");
  return { token, doc: rows[0] };
}

/** A document someone shows (Favoritos or a shown folder): its card and its owner's name. */
export async function cloudShowcaseMeta(user: User, owner: string, docId: string): Promise<ShowcaseItemDTO & { ownerName: string }> {
  const { token, doc } = await shownDoc(user, owner, docId);
  const p = await cloudRequest<{ display_name: string | null; username: string }[]>(`/rest/v1/profiles?id=eq.${owner}&select=display_name,username`, { token });
  return { ...showcaseItemOf(owner, doc), ownerName: p[0]?.display_name || p[0]?.username || "" };
}

/** Its content (a copy in the cloud; each PC downloads each version once). */
export async function cloudShowcaseContent(user: User, owner: string, docId: string): Promise<{ bytes: Buffer; mime: string; fileName: string; title: string }> {
  const { doc } = await shownDoc(user, owner, docId);
  if (!doc.content_key) throw notFound("Ese documento todavía no subió");
  const bytes = await cloudShownFile(user, doc.content_key, MAX_DOC_BYTES);
  return { bytes, mime: mimeFor(doc.ext), fileName: `${doc.title}.${doc.ext}`, title: doc.title };
}

const IMAGE_MIME: Record<string, string> = { webp: "image/webp", jpg: "image/jpeg", png: "image/png", gif: "image/gif", avif: "image/avif" };

/** A cover of what someone shows, by its file name (`?f=`): it never changes, so it's cached for good. */
export async function cloudShownCover(user: User, owner: string, file: string | null): Promise<{ bytes: Buffer; mime: string }> {
  requireCloudId(owner);
  if (!file || !/^[df]-[A-Za-z0-9_-]{6,40}-[0-9a-f]{16,64}\.(webp|jpg|png|gif|avif)$/.test(file)) throw notFound("Sin portada");
  const bytes = await cloudShownFile(user, `${owner}/portadas/${file}`, PROFILE_FILE_MAX_BYTES);
  return { bytes, mime: IMAGE_MIME[file.split(".").pop() ?? ""] ?? "application/octet-stream" };
}

/** The person's own profile (kept on this PC) with what the cloud knows: followers, following and requests. */
export async function withCloudCounts(user: User, own: PublicProfileDTO): Promise<PublicProfileDTO> {
  try {
    const { token, uid } = await cloudSession(user);
    const [n, pending] = await Promise.all([counts(token, uid), pendingRequests(token, uid)]);
    return { ...own, ...n, pendingRequests: pending };
  } catch {
    return own; // offline: what this PC knows
  }
}

/** The cloud id behind a profile id of a route: someone's UUID, or the person's own local id. */
export function cloudTarget(user: User, id: string): string | null {
  if (UUID.test(id)) return id;
  if (id === user.id) return getConnection(user.id, CLOUD_PROVIDER)?.accountId ?? null;
  return null;
}

function forbidden(e: unknown, message: string): never {
  if (e instanceof CloudError && e.status === 403) throw new HttpError(403, "blocked", message);
  throw e;
}

/** Follows someone, or (a private profile) asks to follow them. */
export async function cloudFollow(user: User, id: string): Promise<PublicProfileDTO> {
  requireCloudId(id);
  const { token, uid } = await cloudSession(user);
  if (id === uid) throw badRequest("No podés seguirte a vos mismo");
  const rows = await cloudRequest<{ id: string; private: boolean }[]>(`/rest/v1/profiles?select=id,private&id=eq.${id}`, { token });
  if (!rows[0]) throw notFound("Este perfil no está disponible");
  try {
    if (rows[0].private) {
      await cloudRequest("/rest/v1/follow_requests", { method: "POST", token, body: { requester_id: uid, target_id: id }, prefer: "resolution=ignore-duplicates,return=minimal" });
    } else {
      await cloudRequest("/rest/v1/follows", { method: "POST", token, body: { follower_id: uid, followee_id: id }, prefer: "resolution=ignore-duplicates,return=minimal" });
    }
  } catch (e) {
    forbidden(e, "No podés seguir a esta cuenta");
  }
  return cloudPublicProfile(user, id);
}

/** Stops following, or withdraws a request not yet answered. */
export async function cloudUnfollow(user: User, id: string): Promise<PublicProfileDTO> {
  requireCloudId(id);
  const { token, uid } = await cloudSession(user);
  await Promise.all([
    cloudRequest(`/rest/v1/follows?follower_id=eq.${uid}&followee_id=eq.${id}`, { method: "DELETE", token, prefer: "return=minimal" }),
    cloudRequest(`/rest/v1/follow_requests?requester_id=eq.${uid}&target_id=eq.${id}`, { method: "DELETE", token, prefer: "return=minimal" }),
  ]);
  return cloudPublicProfile(user, id);
}

/** Followers or following of someone the viewer may see (the database hides suspended accounts and blocks). */
export async function cloudFollowList(user: User, id: string, which: "followers" | "following"): Promise<PersonDTO[]> {
  const target = await cloudPublicProfile(user, id);
  if (!target.canSee) throw new HttpError(403, "private", "Esta cuenta es privada: seguila para ver a quién sigue y quién la sigue");
  const { token, uid } = await cloudSession(user);
  const [fk, filter] = which === "followers" ? ["follows_follower_id_fkey", `followee_id=eq.${id}`] : ["follows_followee_id_fkey", `follower_id=eq.${id}`];
  const rows = await cloudRequest<{ p: ProfileRow | null }[]>(`/rest/v1/follows?select=created_at,p:profiles!${fk}(${PERSON})&${filter}&order=created_at.desc&limit=${LIST_MAX}`, { token });
  return people(token, uid, rows.map((r) => r.p));
}

/** Requests to follow the person (a private profile), newest first. */
export async function cloudFollowRequests(user: User): Promise<FollowRequestDTO[]> {
  const { token, uid } = await cloudSession(user);
  const rows = await cloudRequest<{ created_at: string; p: ProfileRow | null }[]>(
    `/rest/v1/follow_requests?select=created_at,p:profiles!follow_requests_requester_id_fkey(${PERSON})&target_id=eq.${uid}&order=created_at.desc&limit=${LIST_MAX}`,
    { token },
  );
  const list = rows.filter((r): r is { created_at: string; p: ProfileRow } => !!r.p);
  const rel = await relations(token, uid, list.map((r) => r.p.id));
  return list.map((r) => ({ ...personOf(r.p, uid, rel), requestedAt: Date.parse(r.created_at) || Date.now() }));
}

export async function cloudAnswerRequest(user: User, requesterId: string, accept: boolean): Promise<FollowRequestDTO[]> {
  requireCloudId(requesterId);
  const { token, uid } = await cloudSession(user);
  if (accept) {
    // Following (with the request as permission) removes the request in the database.
    try {
      await cloudRequest("/rest/v1/follows", { method: "POST", token, body: { follower_id: requesterId, followee_id: uid }, prefer: "resolution=ignore-duplicates,return=minimal" });
    } catch (e) {
      if (e instanceof CloudError && e.status === 403) throw notFound("Esa solicitud ya no está");
      throw e;
    }
  } else {
    const gone = await cloudRequest<unknown[]>(`/rest/v1/follow_requests?requester_id=eq.${requesterId}&target_id=eq.${uid}`, { method: "DELETE", token, prefer: "return=representation" });
    if (!gone?.length) throw notFound("Esa solicitud ya no está");
  }
  return cloudFollowRequests(user);
}

/** Takes someone out of the person's followers (they can ask again; a block keeps them out). */
export async function cloudRemoveFollower(user: User, followerId: string): Promise<void> {
  requireCloudId(followerId);
  const { token, uid } = await cloudSession(user);
  const gone = await cloudRequest<unknown[]>(`/rest/v1/follows?follower_id=eq.${followerId}&followee_id=eq.${uid}`, { method: "DELETE", token, prefer: "return=representation" });
  if (!gone?.length) throw notFound("Esa persona no te sigue");
}

/** Blocking ends every link between the two accounts (the database removes follows and requests both ways). */
export async function cloudBlock(user: User, id: string): Promise<void> {
  requireCloudId(id);
  const { token, uid } = await cloudSession(user);
  if (id === uid) throw badRequest("No podés bloquearte a vos mismo");
  await cloudRequest("/rest/v1/blocks", { method: "POST", token, body: { blocker_id: uid, blocked_id: id }, prefer: "resolution=ignore-duplicates,return=minimal" });
}

export async function cloudUnblock(user: User, id: string): Promise<void> {
  requireCloudId(id);
  const { token, uid } = await cloudSession(user);
  await cloudRequest(`/rest/v1/blocks?blocker_id=eq.${uid}&blocked_id=eq.${id}`, { method: "DELETE", token, prefer: "return=minimal" });
}

/** The accounts the person blocked. */
export async function cloudBlocked(user: User): Promise<PersonDTO[]> {
  const { token, uid } = await cloudSession(user);
  const rows = await cloudRequest<{ p: ProfileRow | null }[]>(
    `/rest/v1/blocks?select=created_at,p:profiles!blocks_blocked_id_fkey(${PERSON})&blocker_id=eq.${uid}&order=created_at.desc&limit=${LIST_MAX}`,
    { token },
  );
  return people(token, uid, rows.map((r) => r.p));
}

/** Reports a profile to the administrator (in the cloud: they may be on any PC). The same report twice is one. */
export async function cloudReport(user: User, input: unknown): Promise<{ id: string | null }> {
  const i = (input ?? {}) as { targetId?: unknown; reason?: unknown; details?: unknown };
  const target = typeof i.targetId === "string" ? i.targetId : "";
  requireCloudId(target);
  if (typeof i.reason !== "string" || !(i.reason in REPORT_REASONS)) throw badRequest("Elegí un motivo");
  const details = typeof i.details === "string" ? i.details.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, 1000) : "";
  const { token, uid } = await cloudSession(user);
  if (target === uid) throw badRequest("No podés reportarte a vos mismo");
  try {
    const rows = await cloudRequest<{ id: string }[]>("/rest/v1/reports?select=id", {
      method: "POST",
      token,
      body: { reporter_id: uid, target_id: target, reason: i.reason, details },
      prefer: "return=representation",
    });
    return { id: rows?.[0]?.id ?? null };
  } catch (e) {
    if (e instanceof CloudError && e.dbCode === "23505") return { id: null };
    throw e;
  }
}

// ---------- the person's own profile, mirrored in the cloud ----------

/** Changes the @username in the cloud first (unique among everyone): taken there, nothing changes here. */
export async function cloudSetUsername(user: User, name: string): Promise<void> {
  const { token, uid } = await cloudSession(user);
  try {
    await cloudRequest(`/rest/v1/profiles?id=eq.${uid}`, { method: "PATCH", token, body: { username: name }, prefer: "return=minimal" });
  } catch (e) {
    if (e instanceof CloudError && e.dbCode === "23505") throw new HttpError(409, "username_taken", "Ese nombre de usuario ya lo usa otra cuenta");
    if (e instanceof CloudError && e.dbCode === "23514") throw badRequest("Ese nombre de usuario no se puede usar");
    throw e;
  }
  setPreference(user, "cloud.username", name);
}

const PARTS: ProfilePart[] = ["avatar", "banner", "background"];
const COLOR = /^#[0-9a-f]{6}$/;

/**
 * The photo, banner and background chosen here, in the cloud: each one goes up when it changes
 * (the version uploaded is remembered: `cloud.<part>.updated` and its key `cloud.<part>.key`), and
 * a removed one is deleted there. Returns the keys the profile shows now.
 */
async function pushProfileImages(user: User): Promise<Record<`${ProfilePart}_key`, string | null>> {
  const keys = {} as Record<`${ProfilePart}_key`, string | null>;
  for (const part of PARTS) {
    const version = getPreference(user, `${part}.remote_id`) ? (getPreference(user, `${part}.updated`) ?? "0") : null;
    let key = getPreference(user, `cloud.${part}.key`);
    if (version && (version !== getPreference(user, `cloud.${part}.updated`) || !key)) {
      const { bytes, mime } = part === "avatar" ? await avatarContent(user) : part === "banner" ? await bannerContent(user) : await backgroundContent(user);
      try {
        key = await uploadProfileImage(user, part, bytes, mime);
      } catch (e) {
        // One chosen before the 5 MB limit: it stays on this PC; the others don't see it until it's changed.
        if (!(e instanceof HttpError && e.code === "too_heavy")) throw e;
        keys[`${part}_key`] = null;
        continue;
      }
      setPreference(user, `cloud.${part}.key`, key);
      setPreference(user, `cloud.${part}.updated`, version);
    } else if (!version && key) {
      await deleteCloudFile(user, key).catch(() => undefined);
      db().prepare("DELETE FROM preferences WHERE user_id = ? AND key IN (?, ?)").run(user.id, `cloud.${part}.key`, `cloud.${part}.updated`);
      key = null;
    }
    keys[`${part}_key`] = version ? key : null;
  }
  return keys;
}

/** Name, public or private, bio, photo, banner, background, Steam and Discord: from this PC to the cloud, where others see them. */
export async function pushCloudProfile(user: User): Promise<void> {
  const { token, uid } = await cloudSession(user);
  const images = await pushProfileImages(user);
  const color = (part: "banner" | "background") => {
    const c = getPreference(user, `${part}.color`);
    return c && COLOR.test(c.toLowerCase()) ? c.toLowerCase() : null;
  };
  await cloudRequest(`/rest/v1/profiles?id=eq.${uid}`, {
    method: "PATCH",
    token,
    body: {
      display_name: profileOf(user).displayName.slice(0, 80),
      private: isPrivate(user.id),
      ...images,
      banner_color: color("banner"),
      background_color: color("background"),
    },
    prefer: "return=minimal",
  });
  const bio = (getPreference(user, "profile.bio") ?? "").slice(0, 300);
  const updated = await cloudRequest<unknown[]>(`/rest/v1/profile_details?user_id=eq.${uid}&select=user_id`, { method: "PATCH", token, body: { bio }, prefer: "return=representation" });
  if (!updated?.length) await cloudRequest("/rest/v1/profile_details", { method: "POST", token, body: { user_id: uid, bio }, prefer: "return=minimal" });
  // Steam and Discord (0.4.6): if only this part fails, the rest is up and it's tried again later.
  try {
    await pushLinkedAccounts(user, token, uid);
    setPreference(user, "cloud.linked", "1");
  } catch (e) {
    setPreference(user, "cloud.linked", "0");
    console.warn("[cloud] Steam/Discord en el perfil:", e instanceof Error ? e.message : e);
  }
  db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = 'cloud.dirty'").run(user.id);
  // Since 0.3.1 the images go up too: once done, a profile from before doesn't need it again.
  setPreference(user, "cloud.images", "1");
}

const pushing = new Map<string, Promise<void>>();

/** Without internet the change waits here and goes up next time (syncCloudProfile). One at a time per person. */
export async function pushCloudProfileOrLater(user: User): Promise<void> {
  const running = pushing.get(user.id);
  if (running) await running.catch(() => undefined);
  const job = pushCloudProfile(user);
  pushing.set(user.id, job);
  try {
    await job;
  } catch {
    setPreference(user, "cloud.dirty", "1");
  } finally {
    if (pushing.get(user.id) === job) pushing.delete(user.id);
  }
}

/** A change that couldn't go up (no internet), or a profile whose images never went up: now. */
export async function syncCloudProfile(user: User): Promise<void> {
  if (!cloudPeople(user) || pushing.has(user.id)) return;
  if (getPreference(user, "cloud.dirty") === "1" || getPreference(user, "cloud.images") !== "1" || getPreference(user, "cloud.linked") !== "1") await pushCloudProfileOrLater(user);
}
