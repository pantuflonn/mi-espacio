import { db, transaction } from "./db";
import { EDITABLE } from "./formats";
import { HttpError, badRequest, notFound } from "./http";
import { getConnection, showOnProfile } from "./connections/store";
import { avatarContent, backgroundContent, backgroundOf, bannerContent, bannerOf, profileOf } from "./profile";
import { isAdmin, plainUser, type User } from "./session";
import * as social from "./social";
import { coverContent, documentContent, folderPathName, getPreference, setPreference } from "./workspace";
import type { FollowRequestDTO, PersonDTO, PublicProfileDTO, ShelfDTO, ShelfDocDTO, ShowcaseItemDTO } from "@/shared/types";
import { PROFILE_FILE_MAX_BYTES, megabytes } from "@/shared/limits";

/**
 * People and their profiles: name, @username, photo, bio, linked Steam/Discord, followers and
 * following, Favoritos (up to four documents) and the folders they chose to show on the profile.
 *
 * What another signed-in user can see of someone: exactly what this module returns, and only when
 * `social.canSeeProfile` allows it (a private profile, only to its followers; never across a
 * block). Email, other folders, other documents and connections' tokens are never part of it, and
 * a document's content is served only when its owner showed it (Favoritos or a folder on the
 * profile), read-only.
 */

export const SHOWCASE_MAX = 4;
const BIO_MAX = 300;
const SHELF_FOLDERS_MAX = 50;
const ID = /^[A-Za-z0-9_-]{6,40}$/;

function userById(id: string): User | null {
  const r = db().prepare("SELECT id, email, name, picture FROM users WHERE id = ?").get(id) as User | undefined;
  return r ? plainUser(r) : null;
}

/**
 * Someone, by id or by @username. With a viewer: a person who blocked the viewer, or a suspended
 * account (except for the administrator), answers as if it weren't there.
 */
function requirePerson(raw: string, viewer?: User): User {
  let id = typeof raw === "string" ? raw : "";
  if (id.startsWith("%40")) id = `@${id.slice(3)}`;
  if (id.startsWith("@")) id = social.idForUsername(id) ?? "";
  const u = ID.test(id) ? userById(id) : null;
  if (!u) throw notFound("Esa persona no existe");
  if (viewer && u.id !== viewer.id) {
    if (social.hasBlocked(u.id, viewer.id)) throw notFound("Este perfil no está disponible");
    if (social.isSuspended(u.id) && !isAdmin(viewer)) throw notFound("Este perfil no está disponible");
  }
  return u;
}

/** The photo URL others use: the owner's own photo through the people route, or none (never the Google one). */
function publicAvatar(u: User): string | null {
  const own = getPreference(u, "avatar.remote_id");
  if (own) return `/api/people/${u.id}/avatar?v=${getPreference(u, "avatar.updated") ?? "0"}`;
  return null;
}

function followCounts(userId: string) {
  const followers = (
    db().prepare("SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? AND u.suspended_at IS NULL").get(userId) as { n: number }
  ).n;
  const following = (
    db().prepare("SELECT COUNT(*) AS n FROM follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = ? AND u.suspended_at IS NULL").get(userId) as { n: number }
  ).n;
  return { followers, following };
}

export function bioOf(u: User): string {
  return getPreference(u, "profile.bio") ?? "";
}

export function setBio(u: User, raw: unknown): string {
  if (typeof raw !== "string") throw badRequest("La biografía tiene que ser texto");
  const bio = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, BIO_MAX);
  setPreference(u, "profile.bio", bio);
  return bio;
}

// ---------- showcase (Favoritos) ----------

function showcaseIds(u: User): string[] {
  try {
    const ids = JSON.parse(getPreference(u, "profile.showcase") ?? "[]");
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string").slice(0, SHOWCASE_MAX) : [];
  } catch {
    return [];
  }
}

interface ShowRow {
  id: string;
  title: string;
  ext: string;
  cover_remote_id: string | null;
  cover_updated_at: number | null;
  content_updated_at: number;
}

/** The showcase documents still there (deleted ones drop out), in the owner's order. */
function showcaseRows(owner: User): ShowRow[] {
  const ids = showcaseIds(owner);
  if (!ids.length) return [];
  const rows = db()
    .prepare(`SELECT id, title, ext, cover_remote_id, cover_updated_at, content_updated_at FROM documents WHERE user_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => "?").join(",")})`)
    .all(owner.id, ...ids) as unknown as ShowRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => byId.get(id)).filter((r): r is ShowRow => !!r);
}

function docCoverUrl(ownerId: string, r: Pick<ShowRow, "id" | "cover_remote_id" | "cover_updated_at">): string | null {
  return r.cover_remote_id ? `/api/people/${ownerId}/showcase/${r.id}/cover?v=${r.cover_updated_at}` : null;
}

function showcaseItem(owner: User, r: ShowRow): ShowcaseItemDTO {
  return {
    id: r.id,
    title: r.title,
    ext: r.ext,
    hasCover: !!r.cover_remote_id,
    coverUrl: docCoverUrl(owner.id, r),
    updatedAt: r.content_updated_at,
  };
}

// ---------- covers shown on the profile: up to 5 MB each (on the PC, any size) ----------

function coverTooHeavy(what: string, bytes: number, fix: string): HttpError {
  return new HttpError(
    413,
    "too_heavy",
    `${what} pesa ${megabytes(bytes)} y lo que se muestra en tu perfil puede pesar hasta ${megabytes(PROFILE_FILE_MAX_BYTES)}. ${fix}`,
  );
}

async function coverBytes(u: User, kind: "folder" | "document", id: string): Promise<number> {
  return (await coverContent(u, kind, id)).bytes.length;
}

/**
 * A new cover for something shown on the profile (in Favoritos, a folder shown there, or a document
 * inside one) can't weigh more than 5 MB; anything else on the PC can.
 */
export function checkShownCover(u: User, kind: "folder" | "document", id: string, size: number) {
  if (size <= PROFILE_FILE_MAX_BYTES) return;
  const shown =
    kind === "folder"
      ? !!db().prepare("SELECT 1 FROM folders WHERE id = ? AND user_id = ? AND on_profile = 1").get(id, u.id)
      : showcaseIds(u).includes(id) ||
        !!db().prepare("SELECT 1 FROM documents d JOIN folders f ON f.id = d.folder_id WHERE d.id = ? AND d.user_id = ? AND f.on_profile = 1").get(id, u.id);
  if (shown) throw coverTooHeavy("Esta portada", size, `Elegí una más liviana, o sacá ${kind === "folder" ? "la carpeta" : "el documento"} de tu perfil.`);
}

/** Sets the showcase: up to four of the user's own documents, in this order (their covers up to 5 MB). */
export async function setShowcase(u: User, raw: unknown): Promise<ShowcaseItemDTO[]> {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) throw badRequest("Lista de documentos inválida");
  const ids = [...new Set(raw as string[])];
  if (ids.length > SHOWCASE_MAX) throw badRequest(`Favoritos admite hasta ${SHOWCASE_MAX} documentos`);
  for (const id of ids) {
    const d = db().prepare("SELECT ext, title, cover_remote_id FROM documents WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(id, u.id) as
      | { ext: string; title: string; cover_remote_id: string | null }
      | undefined;
    if (!d) throw notFound("Uno de los documentos no existe");
    if (!EDITABLE.has(d.ext)) throw badRequest("En Favoritos van documentos de texto (no PDF ni imágenes)");
    if (d.cover_remote_id) {
      const size = await coverBytes(u, "document", id);
      if (size > PROFILE_FILE_MAX_BYTES) throw coverTooHeavy(`La portada de «${d.title}»`, size, "Cambiala por una más liviana para anclarlo.");
    }
  }
  setPreference(u, "profile.showcase", JSON.stringify(ids));
  return showcaseRows(u).map((r) => showcaseItem(u, r));
}

/**
 * A document of `owner` that `viewer` may read: the viewer sees the profile, and the owner showed
 * the document (in Favoritos, or inside a folder shown on the profile). Anything else is a 404.
 */
function requireReadable(viewer: User, owner: User, docId: string): ShowRow {
  const gone = () => new HttpError(404, "not_found", "Ese documento no está disponible");
  if (!social.canSeeProfile(viewer, owner.id)) throw gone();
  const favorite = showcaseRows(owner).find((x) => x.id === docId);
  if (favorite) return favorite;
  const r = db()
    .prepare(
      `SELECT d.id, d.title, d.ext, d.cover_remote_id, d.cover_updated_at, d.content_updated_at, d.folder_id FROM documents d JOIN folders f ON f.id = d.folder_id
       WHERE d.id = ? AND d.user_id = ? AND d.deleted_at IS NULL AND f.deleted_at IS NULL AND f.on_profile = 1`,
    )
    .get(docId, owner.id) as (ShowRow & { folder_id: string }) | undefined;
  // A document the owner left out of the Biblioteca isn't readable either.
  if (!r || !EDITABLE.has(r.ext) || !chosenIn(shelfDocChoice(owner.id), r.folder_id, r.id)) throw gone();
  const { folder_id: _f, ...row } = r;
  void _f;
  return row;
}

/** A document someone showed, for reading. There is no way to save it back. */
export async function showcaseContent(viewer: User, ownerId: string, docId: string): Promise<{ bytes: Buffer; mime: string; fileName: string; title: string }> {
  const owner = requirePerson(ownerId, viewer);
  requireReadable(viewer, owner, docId);
  const { doc, bytes, mime } = await documentContent(owner, docId);
  return { bytes, mime, fileName: doc.fileName, title: doc.title };
}

/**
 * A document someone showed, for its comments: the owner and the document's title. Throws 404 when
 * the person doesn't exist, the viewer can't see their profile, or the document isn't shown.
 */
export function favoriteDoc(viewer: User, ownerId: string, docId: string): { owner: User; title: string } {
  const owner = requirePerson(ownerId, viewer);
  return { owner, title: requireReadable(viewer, owner, docId).title };
}

/** Name and photo of an account, as others see them (for comment authors). */
export function personBrief(viewer: User, id: string): { id: string; name: string; avatarUrl: string | null } {
  const u = userById(id);
  if (!u) return { id, name: "Cuenta eliminada", avatarUrl: null };
  return { id, name: profileOf(u).displayName, avatarUrl: u.id === viewer.id ? profileOf(u).avatarUrl : publicAvatar(u) };
}

export async function showcaseCover(viewer: User, ownerId: string, docId: string) {
  const owner = requirePerson(ownerId, viewer);
  requireReadable(viewer, owner, docId);
  return coverContent(owner, "document", docId);
}

export function showcaseMeta(viewer: User, ownerId: string, docId: string): ShowcaseItemDTO & { ownerName: string } {
  const owner = requirePerson(ownerId, viewer);
  return { ...showcaseItem(owner, requireReadable(viewer, owner, docId)), ownerName: profileOf(owner).displayName };
}

// ---------- the profile's Documentos / Carpetas panel ----------

interface ShelfFolderRow {
  id: string;
  name: string;
  cover_remote_id: string | null;
  cover_updated_at: number | null;
}

interface ShelfDocRow extends ShowRow {
  folder_id: string;
}

const SHELF_DOCS = "profile.shelfDocs";

/**
 * Biblioteca (0.3.8): per shown folder, the documents the owner chose to show. A folder that isn't
 * here shows all of its documents (also the ones made later).
 */
export function shelfDocChoice(userId: string): Record<string, string[]> {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(userId, SHELF_DOCS) as { value: string } | undefined;
  if (!row) return {};
  try {
    const v = JSON.parse(row.value) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return {};
    const out: Record<string, string[]> = {};
    for (const [k, ids] of Object.entries(v as Record<string, unknown>)) if (Array.isArray(ids)) out[k] = ids.filter((x): x is string => typeof x === "string");
    return out;
  } catch {
    return {};
  }
}

/** Whether a document of a shown folder is shown (all of them, unless the owner chose some). */
const chosenIn = (choice: Record<string, string[]>, folderId: string, docId: string) => !choice[folderId] || choice[folderId].includes(docId);

/**
 * `ids`: the documents of a shown folder that the Biblioteca shows; null: all of them (also the
 * ones made later). Returns the owner's Biblioteca.
 */
export function setShelfFolderDocs(u: User, folderId: string, ids: unknown): ShelfDTO {
  const f = db().prepare("SELECT id FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND on_profile = 1").get(folderId, u.id);
  if (!f) throw notFound("Esa carpeta no está en tu Biblioteca");
  const choice = shelfDocChoice(u.id);
  if (ids === null) delete choice[folderId];
  else {
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw badRequest("Lista de documentos inválida");
    const inFolder = new Set(
      (db().prepare("SELECT id FROM documents WHERE folder_id = ? AND user_id = ? AND deleted_at IS NULL").all(folderId, u.id) as { id: string }[]).map((r) => r.id),
    );
    choice[folderId] = [...new Set(ids as string[])].filter((id) => inFolder.has(id));
  }
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)").run(u.id, SHELF_DOCS, JSON.stringify(choice));
  return shelf(u, u.id);
}

/** The folders the owner shows on the profile and their (text) documents, if the viewer sees the profile. */
export function shelf(viewer: User, ownerId: string): ShelfDTO {
  const owner = requirePerson(ownerId, viewer);
  if (!social.canSeeProfile(viewer, owner.id)) return { folders: [] };
  const folders = db()
    .prepare("SELECT id, name, cover_remote_id, cover_updated_at FROM folders WHERE user_id = ? AND deleted_at IS NULL AND on_profile = 1 ORDER BY sort_index, created_at")
    .all(owner.id) as unknown as ShelfFolderRow[];
  const docs = db()
    .prepare(
      `SELECT d.id, d.title, d.ext, d.folder_id, d.cover_remote_id, d.cover_updated_at, d.content_updated_at FROM documents d JOIN folders f ON f.id = d.folder_id
       WHERE d.user_id = ? AND d.deleted_at IS NULL AND f.deleted_at IS NULL AND f.on_profile = 1 ORDER BY d.sort_index, d.created_at`,
    )
    .all(owner.id) as unknown as ShelfDocRow[];
  // A folder inside another one shows with its path: «Facultad › Cálculos».
  for (const f of folders) f.name = folderPathName(owner.id, f.id) || f.name;
  const byFolder = new Map<string, ShelfDocDTO[]>();
  for (const f of folders) byFolder.set(f.id, []);
  const names = new Map(folders.map((f) => [f.id, f.name]));
  const choice = shelfDocChoice(owner.id);
  for (const d of docs) {
    if (!EDITABLE.has(d.ext) || !chosenIn(choice, d.folder_id, d.id)) continue;
    byFolder.get(d.folder_id)?.push({
      id: d.id,
      title: d.title,
      ext: d.ext,
      folderId: d.folder_id,
      folderName: names.get(d.folder_id) ?? "",
      coverUrl: docCoverUrl(owner.id, d),
      updatedAt: d.content_updated_at,
    });
  }
  return {
    folders: folders.map((f) => ({
      id: f.id,
      name: f.name,
      coverUrl: f.cover_remote_id ? `/api/people/${owner.id}/folders/${f.id}/cover?v=${f.cover_updated_at}` : null,
      documents: byFolder.get(f.id) ?? [],
      // Only the owner sees whether they chose some documents of it.
      ...(viewer.id === owner.id ? { chosen: !!choice[f.id] } : {}),
    })),
  };
}

/** A document the person shows on their profile: in Favoritos (position 1–4), in a shown folder, or both. */
export interface ShownDoc {
  id: string;
  title: string;
  ext: string;
  content_version: number;
  content_updated_at: number;
  cover_remote_id: string | null;
  cover_updated_at: number | null;
  /** Its place in Favoritos (1–4), if it's there. */
  position: number | null;
  /** The shown folder it is in, if it is in one. */
  folderId: string | null;
}

/** Everything the person shows on their profile (what goes to the cloud): shown folders in order and their documents, and Favoritos. */
export function profileSelection(u: User): { folders: (ShelfFolderRow & { position: number })[]; docs: ShownDoc[] } {
  const folders = (
    db()
      .prepare("SELECT id, name, cover_remote_id, cover_updated_at FROM folders WHERE user_id = ? AND deleted_at IS NULL AND on_profile = 1 ORDER BY sort_index, created_at")
      .all(u.id) as unknown as ShelfFolderRow[]
  ).map((f, i) => ({ ...f, name: folderPathName(u.id, f.id) || f.name, position: i }));
  const shown = new Set(folders.map((f) => f.id));
  const docs = new Map<string, ShownDoc>();
  const cols = "d.id, d.title, d.ext, d.folder_id, d.content_version, d.content_updated_at, d.cover_remote_id, d.cover_updated_at";
  type Row = Omit<ShownDoc, "position" | "folderId"> & { folder_id: string };
  const inFolders = db()
    .prepare(`SELECT ${cols} FROM documents d JOIN folders f ON f.id = d.folder_id WHERE d.user_id = ? AND d.deleted_at IS NULL AND f.deleted_at IS NULL AND f.on_profile = 1 ORDER BY d.sort_index, d.created_at`)
    .all(u.id) as unknown as Row[];
  const choice = shelfDocChoice(u.id);
  for (const d of inFolders) {
    if (!EDITABLE.has(d.ext) || !chosenIn(choice, d.folder_id, d.id)) continue;
    const { folder_id, ...rest } = d;
    docs.set(d.id, { ...rest, position: null, folderId: folder_id });
  }
  const favIds = showcaseIds(u);
  if (favIds.length) {
    const favs = db()
      .prepare(`SELECT ${cols} FROM documents d WHERE d.user_id = ? AND d.deleted_at IS NULL AND d.id IN (${favIds.map(() => "?").join(",")})`)
      .all(u.id, ...favIds) as unknown as Row[];
    const byId = new Map(favs.map((d) => [d.id, d]));
    let position = 0;
    for (const id of favIds) {
      const d = byId.get(id);
      if (!d || !EDITABLE.has(d.ext)) continue;
      position++;
      const { folder_id, ...rest } = d;
      const had = docs.get(id);
      docs.set(id, { ...rest, position, folderId: had?.folderId ?? (shown.has(folder_id) ? folder_id : null) });
    }
  }
  return { folders, docs: [...docs.values()] };
}

/** Which of the user's folders appear on their profile (all others stay private); their covers, and their documents', up to 5 MB. */
export async function setShelfFolders(u: User, raw: unknown): Promise<ShelfDTO> {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) throw badRequest("Lista de carpetas inválida");
  const ids = [...new Set(raw as string[])];
  if (ids.length > SHELF_FOLDERS_MAX) throw badRequest(`Podés mostrar hasta ${SHELF_FOLDERS_MAX} carpetas`);
  for (const id of ids) {
    const f = db().prepare("SELECT name, cover_remote_id FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(id, u.id) as
      | { name: string; cover_remote_id: string | null }
      | undefined;
    if (!f) throw notFound("Una de las carpetas no existe");
    if (f.cover_remote_id) {
      const size = await coverBytes(u, "folder", id);
      if (size > PROFILE_FILE_MAX_BYTES) throw coverTooHeavy(`La portada de la carpeta «${f.name}»`, size, "Cambiala por una más liviana para mostrarla.");
    }
    const docs = db()
      .prepare("SELECT id, title FROM documents WHERE folder_id = ? AND user_id = ? AND deleted_at IS NULL AND cover_remote_id IS NOT NULL")
      .all(id, u.id) as unknown as { id: string; title: string }[];
    for (const d of docs) {
      const size = await coverBytes(u, "document", d.id);
      if (size > PROFILE_FILE_MAX_BYTES) throw coverTooHeavy(`La portada de «${d.title}» (en «${f.name}»)`, size, "Cambiala por una más liviana para mostrar la carpeta.");
    }
  }
  transaction(() => {
    db().prepare("UPDATE folders SET on_profile = 0 WHERE user_id = ?").run(u.id);
    for (const id of ids) db().prepare("UPDATE folders SET on_profile = 1 WHERE id = ? AND user_id = ?").run(id, u.id);
  });
  return shelf(u, u.id);
}

export async function shelfFolderCover(viewer: User, ownerId: string, folderId: string) {
  const owner = requirePerson(ownerId, viewer);
  const shown = social.canSeeProfile(viewer, owner.id) && db().prepare("SELECT 1 FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL AND on_profile = 1").get(folderId, owner.id);
  if (!shown) throw notFound("Sin portada");
  return coverContent(owner, "folder", folderId);
}

// ---------- profiles and follows ----------

function pendingRequestCount(userId: string): number {
  return (
    db()
      .prepare("SELECT COUNT(*) AS n FROM follow_requests r JOIN users u ON u.id = r.requester_id WHERE r.target_id = ? AND u.suspended_at IS NULL")
      .get(userId) as { n: number }
  ).n;
}

export function publicProfile(viewer: User, id: string): PublicProfileDTO {
  const u = requirePerson(id, viewer);
  const me = u.id === viewer.id;
  const canSee = social.canSeeProfile(viewer, u.id);
  const created = (db().prepare("SELECT created_at FROM users WHERE id = ?").get(u.id) as { created_at: number }).created_at;
  const connections: PublicProfileDTO["connections"] = [];
  if (canSee) {
    for (const provider of ["steam", "discord"] as const) {
      const c = getConnection(u.id, provider);
      if (c && showOnProfile(u.id, provider)) connections.push({ id: provider, name: c.accountName, url: c.accountUrl, avatarUrl: c.avatarUrl });
    }
  }
  return {
    id: u.id,
    username: social.usernameOf(u),
    displayName: profileOf(u).displayName,
    avatarUrl: me ? profileOf(u).avatarUrl : publicAvatar(u),
    ...bannerOf(u),
    ...backgroundOf(u),
    bio: canSee ? bioOf(u) : "",
    memberSince: created,
    ...followCounts(u.id),
    isMe: me,
    iFollow: !me && social.isFollowing(viewer.id, u.id),
    followsMe: !me && social.isFollowing(u.id, viewer.id),
    private: social.isPrivate(u.id),
    canSee,
    requested: !me && social.hasRequested(viewer.id, u.id),
    requestsMe: !me && social.hasRequested(u.id, viewer.id),
    blockedByMe: !me && social.hasBlocked(viewer.id, u.id),
    pendingRequests: me ? pendingRequestCount(u.id) : 0,
    ...(isAdmin(viewer) && !me ? { suspended: social.isSuspended(u.id) } : {}),
    connections,
    showcase: canSee ? showcaseRows(u).map((r) => showcaseItem(u, r)) : [],
  };
}

function person(viewer: User, u: User): PersonDTO {
  const me = u.id === viewer.id;
  return {
    id: u.id,
    username: social.usernameOf(u),
    displayName: profileOf(u).displayName,
    avatarUrl: me ? profileOf(u).avatarUrl : publicAvatar(u),
    isMe: me,
    iFollow: !me && social.isFollowing(viewer.id, u.id),
    private: social.isPrivate(u.id),
    requested: !me && social.hasRequested(viewer.id, u.id),
  };
}

/** Follows someone, or (a private profile) asks to follow them. */
export function follow(viewer: User, id: string): PublicProfileDTO {
  const u = requirePerson(id, viewer);
  social.startFollowing(viewer, u.id);
  return publicProfile(viewer, u.id);
}

/** Stops following, or withdraws a request not yet answered. */
export function unfollow(viewer: User, id: string): PublicProfileDTO {
  const u = requirePerson(id, viewer);
  social.stopFollowing(viewer, u.id);
  return publicProfile(viewer, u.id);
}

/** People the viewer may see in a list: not suspended, and no block either way. */
const VISIBLE_TO_VIEWER = `u.suspended_at IS NULL AND NOT EXISTS (
  SELECT 1 FROM blocks b WHERE (b.blocker_id = ? AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?))`;

export function followList(viewer: User, id: string, which: "followers" | "following"): PersonDTO[] {
  const u = requirePerson(id, viewer);
  if (!social.canSeeProfile(viewer, u.id)) throw new HttpError(403, "private", "Esta cuenta es privada: seguila para ver a quién sigue y quién la sigue");
  const rows = db()
    .prepare(
      which === "followers"
        ? `SELECT u.id, u.email, u.name, u.picture FROM follows f JOIN users u ON u.id = f.follower_id WHERE f.followee_id = ? AND ${VISIBLE_TO_VIEWER} ORDER BY f.created_at DESC LIMIT 500`
        : `SELECT u.id, u.email, u.name, u.picture FROM follows f JOIN users u ON u.id = f.followee_id WHERE f.follower_id = ? AND ${VISIBLE_TO_VIEWER} ORDER BY f.created_at DESC LIMIT 500`,
    )
    .all(u.id, viewer.id, viewer.id) as unknown as User[];
  return rows.map((x) => person(viewer, plainUser(x)));
}

/** Requests to follow the user (a private profile), newest first. */
export function followRequests(owner: User): FollowRequestDTO[] {
  const rows = db()
    .prepare(
      `SELECT u.id, u.email, u.name, u.picture, r.created_at FROM follow_requests r JOIN users u ON u.id = r.requester_id
       WHERE r.target_id = ? AND u.suspended_at IS NULL ORDER BY r.created_at DESC LIMIT 500`,
    )
    .all(owner.id) as unknown as (User & { created_at: number })[];
  return rows.map((r) => ({ ...person(owner, plainUser(r)), requestedAt: r.created_at }));
}

export function answerRequest(owner: User, requesterId: string, accept: boolean): FollowRequestDTO[] {
  const done = accept ? social.acceptRequest(owner, requesterId) : social.rejectRequest(owner, requesterId);
  if (!done) throw notFound("Esa solicitud ya no está");
  return followRequests(owner);
}

export function removeFollower(owner: User, followerId: string): void {
  if (!social.removeFollower(owner, followerId)) throw notFound("Esa persona no te sigue");
}

export function blockPerson(viewer: User, id: string): void {
  const u = requirePerson(id);
  social.block(viewer, u.id);
}

export function unblockPerson(viewer: User, id: string): void {
  const u = requirePerson(id);
  social.unblock(viewer, u.id);
}

/** The accounts the user blocked. */
export function blockedPeople(viewer: User): PersonDTO[] {
  const rows = db()
    .prepare("SELECT u.id, u.email, u.name, u.picture FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = ? ORDER BY b.created_at DESC LIMIT 500")
    .all(viewer.id) as unknown as User[];
  return rows.map((x) => person(viewer, plainUser(x)));
}

/**
 * People with an account here whose name or @username matches. Private profiles appear too (name
 * and photo); suspended accounts and anyone across a block don't. This PC's local user has none.
 */
export function searchPeople(viewer: User, raw: string): PersonDTO[] {
  const q = raw.trim().replace(/^@+/, "").toLowerCase().slice(0, 60);
  if (!q) return [];
  const rows = db()
    .prepare(
      `SELECT u.id, u.email, u.name, u.picture, u.username, COALESCE(p.value, u.username, '') AS shown FROM users u
       LEFT JOIN preferences p ON p.user_id = u.id AND p.key = 'profile.name'
       WHERE (u.email != 'local@localhost' OR u.id = ?) AND ${VISIBLE_TO_VIEWER}`,
    )
    .all(viewer.id, viewer.id, viewer.id) as unknown as (User & { shown: string; username: string | null })[];
  const rank = (r: { shown: string; username: string | null }) => {
    const name = (r.shown ?? "").toLowerCase();
    const handle = r.username ?? "";
    if (handle === q) return 0;
    if (handle.startsWith(q) || name.startsWith(q)) return 1;
    return 2;
  };
  return rows
    .filter((r) => (r.shown ?? "").toLowerCase().includes(q) || (r.username ?? "").includes(q))
    .sort((a, b) => rank(a) - rank(b) || (a.shown ?? "").localeCompare(b.shown ?? "", "es"))
    .slice(0, 30)
    .map((r) => person(viewer, plainUser(r)));
}

export async function avatarOf(id: string) {
  return avatarContent(requirePerson(id));
}

/** The banner of someone's profile (seen, like the photo, by everyone who sees the profile's head). */
export async function bannerImageOf(viewer: User, id: string) {
  return bannerContent(requirePerson(id, viewer));
}

/** The background of someone's profile page (seen, like the banner, by everyone who sees the profile). */
export async function backgroundImageOf(viewer: User, id: string) {
  return backgroundContent(requirePerson(id, viewer));
}
