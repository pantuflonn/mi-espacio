import { db, transaction } from "../db";
import { profileSelection } from "../people";
import type { User } from "../session";
import { coverContent, documentContent } from "../workspace";
import { PROFILE_FILE_MAX_BYTES } from "@/shared/limits";
import { contentName, deleteCloudFile, imageExt, uploadCloudFile } from "./files";
import { cloudRequest } from "./request";
import { cloudSession } from "./session";

/**
 * What each person shows on their profile, in the cloud, so it's seen from any PC (2-dic, 0.3.2):
 * the documents of Favoritos and of the folders shown there, with their covers. Supabase keeps the
 * list (published_folders, published_docs: who sees it is decided there, as for the profile), and
 * R2 (the «miiseik-archivos» Worker) keeps a copy of each document and cover.
 *
 * The documents stay in the PC; what goes up is a copy, made again when the document changes (a
 * moment after the last save), and taken down when it stops being shown. Each copy and cover is
 * uploaded only when it changed (cloud_published remembers what went up), and its name carries its
 * content's hash, so the other PCs download each version once.
 */

export const MAX_DOC_BYTES = 20 * 1024 * 1024;

interface Rec {
  kind: "folder" | "doc";
  local_id: string;
  cloud_id: string;
  content_key: string | null;
  content_version: number | null;
  cover_key: string | null;
  cover_version: number | null;
}

interface CloudFolder {
  id: string;
  local_id: string;
  cover_key: string | null;
}

interface CloudDoc {
  id: string;
  local_id: string;
  content_key: string | null;
  content_size: number;
  cover_key: string | null;
}

const UPSERT = "resolution=merge-duplicates,return=representation";

const chains = new Map<string, Promise<unknown>>();

/** Brings the cloud in line with what the person shows now (in a couple of requests); one at a time per person. */
export function pushPublished(user: User): Promise<void> {
  const prev = chains.get(user.id) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(() => push(user));
  const tail = run.catch(() => undefined);
  chains.set(user.id, tail);
  void tail.then(() => {
    if (chains.get(user.id) === tail) chains.delete(user.id);
  });
  return run;
}

async function push(user: User): Promise<void> {
  const { token, uid } = await cloudSession(user);
  const want = profileSelection(user);
  const records = new Map(
    (db().prepare("SELECT kind, local_id, cloud_id, content_key, content_version, cover_key, cover_version FROM cloud_published WHERE user_id = ?").all(user.id) as unknown as Rec[]).map(
      (r) => [`${r.kind}:${r.local_id}`, r],
    ),
  );
  const [cloudFolders, cloudDocs] = await Promise.all([
    cloudRequest<CloudFolder[]>(`/rest/v1/published_folders?owner_id=eq.${uid}&select=id,local_id,cover_key`, { token }),
    cloudRequest<CloudDoc[]>(`/rest/v1/published_docs?owner_id=eq.${uid}&select=id,local_id,content_key,content_size,cover_key`, { token }),
  ]);
  const cloudDocBy = new Map(cloudDocs.map((d) => [d.local_id, d]));
  const cloudFolderBy = new Map(cloudFolders.map((f) => [f.local_id, f]));

  /** The cover's key in the cloud: the one already there if the cover didn't change, else uploaded now. */
  const coverKey = async (kind: "folder" | "document", id: string, version: number | null, rec: Rec | undefined, current: string | null | undefined) => {
    if (rec?.cover_key && rec.cover_version === version && current === rec.cover_key) return rec.cover_key;
    const c = await coverContent(user, kind, id).catch(() => null);
    if (!c) return current ?? null;
    const ext = imageExt(c.mime);
    if (!ext || c.bytes.length > PROFILE_FILE_MAX_BYTES) return null;
    const key = `${uid}/portadas/${kind === "folder" ? "f" : "d"}-${id}-${contentName(c.bytes, ext)}`;
    await uploadCloudFile(user, key, c.bytes, c.mime);
    return key;
  };

  // Folders shown (their cover, name and order).
  const folderRows: { owner_id: string; local_id: string; name: string; cover_key: string | null; position: number }[] = [];
  const folderCover = new Map<string, number | null>();
  for (const f of want.folders) {
    const rec = records.get(`folder:${f.id}`);
    const cover = f.cover_remote_id ? await coverKey("folder", f.id, f.cover_updated_at, rec, cloudFolderBy.get(f.id)?.cover_key) : null;
    folderCover.set(f.id, f.cover_updated_at);
    folderRows.push({ owner_id: uid, local_id: f.id, name: f.name.slice(0, 120) || "Carpeta", cover_key: cover, position: f.position });
  }

  // Documents shown (a copy of their content, cover, place in Favoritos and folder).
  const docRows: {
    owner_id: string;
    local_id: string;
    folder_local: string | null;
    showcase_position: number | null;
    title: string;
    ext: string;
    content_key: string;
    content_size: number;
    cover_key: string | null;
    content_updated_at: string;
  }[] = [];
  const versions = new Map<string, { content: number; cover: number | null }>();
  for (const d of want.docs) {
    const rec = records.get(`doc:${d.id}`);
    const there = cloudDocBy.get(d.id);
    let contentKey: string;
    let size: number;
    if (rec?.content_key && rec.content_version === d.content_version && there?.content_key === rec.content_key) {
      contentKey = rec.content_key;
      size = there.content_size;
    } else {
      const got = await documentContent(user, d.id).catch(() => null);
      if (!got && there?.content_key) {
        // Not readable right now (a document only in Drive, offline): the copy already there stays.
        contentKey = there.content_key;
        size = there.content_size;
        const cover = d.cover_remote_id ? await coverKey("document", d.id, d.cover_updated_at, rec, there.cover_key) : null;
        versions.set(d.id, { content: rec?.content_version ?? -1, cover: d.cover_updated_at });
        docRows.push({ owner_id: uid, local_id: d.id, folder_local: d.folderId, showcase_position: d.position, title: d.title.slice(0, 200) || "Sin título", ext: d.ext, content_key: contentKey, content_size: size, cover_key: cover, content_updated_at: new Date(d.content_updated_at).toISOString() });
        continue;
      }
      if (!got) continue;
      const bytes = got.bytes;
      if (!bytes.length || bytes.length > MAX_DOC_BYTES) continue;
      contentKey = `${uid}/docs/${d.id}-${contentName(bytes, d.ext)}`;
      if (there?.content_key !== contentKey) await uploadCloudFile(user, contentKey, bytes, "application/octet-stream");
      size = bytes.length;
    }
    const cover = d.cover_remote_id ? await coverKey("document", d.id, d.cover_updated_at, rec, there?.cover_key) : null;
    versions.set(d.id, { content: d.content_version, cover: d.cover_updated_at });
    docRows.push({
      owner_id: uid,
      local_id: d.id,
      folder_local: d.folderId,
      showcase_position: d.position,
      title: d.title.slice(0, 200) || "Sin título",
      ext: d.ext,
      content_key: contentKey,
      content_size: size,
      cover_key: cover,
      content_updated_at: new Date(d.content_updated_at).toISOString(),
    });
  }

  // What stopped being shown goes first (its place in Favoritos may be someone else's now).
  const keepDocs = new Set(docRows.map((r) => r.local_id));
  const staleDocs = cloudDocs.filter((d) => !keepDocs.has(d.local_id));
  if (staleDocs.length) await cloudRequest(`/rest/v1/published_docs?owner_id=eq.${uid}&id=in.(${staleDocs.map((d) => d.id).join(",")})`, { method: "DELETE", token, prefer: "return=minimal" });

  const savedFolders = folderRows.length
    ? await cloudRequest<CloudFolder[]>("/rest/v1/published_folders?on_conflict=owner_id,local_id&select=id,local_id,cover_key", { method: "POST", token, body: folderRows, prefer: UPSERT })
    : [];
  const folderId = new Map(savedFolders.map((f) => [f.local_id, f.id]));
  const rows = docRows
    .map(({ folder_local, ...r }) => ({ ...r, folder_id: folder_local ? (folderId.get(folder_local) ?? null) : null }))
    .filter((r) => r.folder_id || r.showcase_position);
  const savedDocs = rows.length
    ? await cloudRequest<CloudDoc[]>("/rest/v1/published_docs?on_conflict=owner_id,local_id&select=id,local_id,content_key,content_size,cover_key", {
        method: "POST",
        token,
        body: rows,
        prefer: UPSERT,
        timeoutMs: 30_000,
      })
    : [];
  const keepFolders = new Set(folderRows.map((r) => r.local_id));
  const staleFolders = cloudFolders.filter((f) => !keepFolders.has(f.local_id));
  if (staleFolders.length) await cloudRequest(`/rest/v1/published_folders?owner_id=eq.${uid}&id=in.(${staleFolders.map((f) => f.id).join(",")})`, { method: "DELETE", token, prefer: "return=minimal" });

  transaction(() => {
    db().prepare("DELETE FROM cloud_published WHERE user_id = ?").run(user.id);
    const add = db().prepare(
      "INSERT INTO cloud_published (user_id, kind, local_id, cloud_id, content_key, content_version, cover_key, cover_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const f of savedFolders) add.run(user.id, "folder", f.local_id, f.id, null, null, f.cover_key, f.cover_key ? (folderCover.get(f.local_id) ?? null) : null);
    for (const d of savedDocs) {
      const v = versions.get(d.local_id);
      add.run(user.id, "doc", d.local_id, d.id, d.content_key, v?.content ?? null, d.cover_key, d.cover_key ? (v?.cover ?? null) : null);
    }
  });

  // The copies and covers nothing points at anymore (earlier versions, things no longer shown).
  const used = new Set<string>([...savedFolders.map((f) => f.cover_key), ...savedDocs.flatMap((d) => [d.content_key, d.cover_key])].filter((k): k is string => !!k));
  const old = [...cloudFolders.map((f) => f.cover_key), ...cloudDocs.flatMap((d) => [d.content_key, d.cover_key])].filter((k): k is string => !!k && !used.has(k));
  for (const key of new Set(old)) await deleteCloudFile(user, key).catch(() => undefined);
}

// ---------- when: a moment after a change, one at a time per person ----------

const timers = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<void>>();
const again = new Set<string>();

function userOf(userId: string): User | null {
  const r = db().prepare("SELECT id, email, name, picture FROM users WHERE id = ?").get(userId) as User | undefined;
  return r ?? null;
}

function connected(userId: string): boolean {
  return !!db().prepare("SELECT 1 FROM connections WHERE user_id = ? AND provider = 'miiseik'").get(userId);
}

/**
 * Publishes again in a moment: after the profile's selection changes (Favoritos, shown folders),
 * a cover, a name, a move or a delete, or a save of a document that is shown. Without a
 * connection it is marked and done the next time the app opens.
 */
export function publishSoon(userId: string, delayMs = 4000) {
  if (!connected(userId)) return;
  clearTimeout(timers.get(userId));
  const timer = setTimeout(() => {
    timers.delete(userId);
    void runPublish(userId);
  }, delayMs);
  timer.unref?.();
  timers.set(userId, timer);
}

async function runPublish(userId: string): Promise<void> {
  if (running.has(userId)) {
    again.add(userId);
    return running.get(userId);
  }
  const user = userOf(userId);
  if (!user) return;
  const job = (async () => {
    try {
      await pushPublished(user);
      db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = 'cloud.publishDirty'").run(userId);
    } catch (e) {
      db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, 'cloud.publishDirty', '1')").run(userId);
      console.warn("[lo social] no se pudo publicar lo del perfil:", e instanceof Error ? e.message : e);
    } finally {
      running.delete(userId);
      if (again.delete(userId)) publishSoon(userId, 1000);
    }
  })();
  running.set(userId, job);
  return job;
}

/** Publishes now and waits (after choosing Favoritos or shown folders: the cloud has it before answering). */
export async function publishNow(user: User): Promise<void> {
  if (!connected(user.id)) return;
  clearTimeout(timers.get(user.id));
  timers.delete(user.id);
  await runPublish(user.id);
}

/** A saved document: publish again only if it is shown on the profile (most saves aren't). */
export function publishIfShown(userId: string, docId: string) {
  const shown = db().prepare("SELECT 1 FROM cloud_published WHERE user_id = ? AND kind = 'doc' AND local_id = ?").get(userId, docId);
  if (shown) publishSoon(userId, 15_000);
}

/** Publishes again in a moment if the person shows anything on the profile (or showed: to take it down). */
export function publishSoonIfAny(userId: string) {
  const any =
    db().prepare("SELECT 1 FROM cloud_published WHERE user_id = ? LIMIT 1").get(userId) ??
    db().prepare("SELECT 1 FROM folders WHERE user_id = ? AND on_profile = 1 AND deleted_at IS NULL LIMIT 1").get(userId) ??
    db().prepare("SELECT 1 FROM preferences WHERE user_id = ? AND key = 'profile.showcase' AND value NOT IN ('', '[]')").get(userId);
  if (any) publishSoon(userId);
}

/** When the app opens: what didn't go up for lack of connection, or never went up (before 0.3.2). */
export function publishPending(user: User) {
  const has = (key: string) => !!db().prepare("SELECT 1 FROM preferences WHERE user_id = ? AND key = ?").get(user.id, key);
  if (has("cloud.published") && !has("cloud.publishDirty")) return;
  if (!connected(user.id)) return;
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, 'cloud.published', '1')").run(user.id);
  publishSoon(user.id, 3000);
}
