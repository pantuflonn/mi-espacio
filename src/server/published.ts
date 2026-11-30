import { config } from "./config";
import { db, now, transaction } from "./db";
import { EDITABLE, cleanName, mimeFor, splitName } from "./formats";
import { HttpError, badRequest, notFound } from "./http";
import type { User } from "./session";
import { keepsOnDevice } from "./storage-choice";
import { ensureWorkspace, removeCover, serialized, setCover } from "./workspace";

/**
 * What someone who keeps their documents on their own computer shows on their profile.
 *
 * Online, those documents never reach the server (their browser keeps them, src/client/device),
 * except copies of what the person chose to show: documents in Favoritos and the documents of the
 * folders shown on the profile. Their browser sends each copy when it is shown and again every
 * time it is saved, and withdraws it when it stops being shown. The copies live in the server's
 * store for that account (data/publicados/<account>) and in the same tables as any library, so
 * profiles, the reading view and comments work exactly as for everyone else.
 *
 * Ids come from the person's browser (it named the folder or document first); one already used by
 * another account is refused.
 */

const ID = /^[A-Za-z0-9_-]{8,40}$/;

function requireDevice(user: User) {
  if (!keepsOnDevice(user.id)) throw new HttpError(409, "not_device", "Esto es para quien guarda sus documentos en su PC");
}

function requireId(raw: unknown): string {
  if (typeof raw !== "string" || !ID.test(raw)) throw badRequest("Identificador inválido");
  return raw;
}

interface FolderRow {
  id: string;
  user_id: string;
  name: string;
  remote_id: string;
  deleted_at: number | null;
}

interface DocRow {
  id: string;
  user_id: string;
  folder_id: string;
  title: string;
  ext: string;
  remote_id: string;
  size: number;
  deleted_at: number | null;
}

function ownedFolder(user: User, id: string): FolderRow | undefined {
  const row = db().prepare("SELECT id, user_id, name, remote_id, deleted_at FROM folders WHERE id = ?").get(id) as FolderRow | undefined;
  if (row && row.user_id !== user.id) throw new HttpError(409, "id_taken", "Ese identificador ya está en uso");
  return row;
}

function ownedDoc(user: User, id: string): DocRow | undefined {
  const row = db().prepare("SELECT id, user_id, folder_id, title, ext, remote_id, size, deleted_at FROM documents WHERE id = ?").get(id) as DocRow | undefined;
  if (row && row.user_id !== user.id) throw new HttpError(409, "id_taken", "Ese identificador ya está en uso");
  return row;
}

/** What is shown now: the browser compares it with its library to keep the copies up to date. */
export function publishedState(user: User) {
  requireDevice(user);
  const folders = db()
    .prepare("SELECT id, name, on_profile FROM folders WHERE user_id = ? AND deleted_at IS NULL")
    .all(user.id) as unknown as { id: string; name: string; on_profile: number }[];
  const documents = db()
    .prepare("SELECT id, folder_id, title, ext, content_version FROM documents WHERE user_id = ? AND deleted_at IS NULL")
    .all(user.id) as unknown as { id: string; folder_id: string; title: string; ext: string; content_version: number }[];
  let showcase: string[] = [];
  const pref = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'profile.showcase'").get(user.id) as { value: string } | undefined;
  try {
    const ids = JSON.parse(pref?.value ?? "[]");
    if (Array.isArray(ids)) showcase = ids.filter((x): x is string => typeof x === "string");
  } catch {
    /* none */
  }
  return {
    folders: folders.map((f) => ({ id: f.id, name: f.name, onProfile: f.on_profile === 1 })),
    documents: documents.map((d) => ({ id: d.id, folderId: d.folder_id, title: d.title, ext: d.ext, version: d.content_version })),
    showcase,
  };
}

/** A folder (its name, for the profile). Shown or not on the profile is set apart (/api/profile/folders). */
export async function publishFolder(user: User, rawId: unknown, input: unknown) {
  requireDevice(user);
  const id = requireId(rawId);
  const i = (input ?? {}) as { name?: unknown; sort?: unknown };
  const name = typeof i.name === "string" ? cleanName(i.name) : "";
  if (!name) throw badRequest("Falta el nombre de la carpeta");
  const sort = typeof i.sort === "number" && Number.isFinite(i.sort) ? i.sort : 0;
  return serialized(`pub-folder:${id}`, async () => {
    const ws = await ensureWorkspace(user);
    const row = ownedFolder(user, id);
    const t = now();
    if (!row) {
      const remote = await ws.storage.createFolder(name, ws.rootId, { wsRole: "folder", wsId: id });
      db()
        .prepare("INSERT INTO folders (id, user_id, name, remote_id, sort_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(id, user.id, name, remote.id, sort, t, t);
    } else {
      if (row.name !== name) await ws.storage.rename(row.remote_id, name).catch(() => undefined);
      db().prepare("UPDATE folders SET name = ?, sort_index = ?, updated_at = ?, deleted_at = NULL WHERE id = ?").run(name, sort, t, id);
    }
    return { id, name };
  });
}

/** Withdraws a folder and every copy in it (comments stay, and come back if it is shown again). */
export async function unpublishFolder(user: User, rawId: unknown) {
  requireDevice(user);
  const id = requireId(rawId);
  const row = ownedFolder(user, id);
  if (!row || row.deleted_at) return;
  const docs = db().prepare("SELECT id FROM documents WHERE folder_id = ? AND deleted_at IS NULL").all(id) as unknown as { id: string }[];
  for (const d of docs) await unpublishDocument(user, d.id);
  const ws = await ensureWorkspace(user);
  await ws.storage.trash(row.remote_id).catch(() => undefined);
  db().prepare("UPDATE folders SET deleted_at = ?, on_profile = 0 WHERE id = ?").run(now(), id);
}

function publishedBytes(userId: string, exceptDoc: string): number {
  return (
    db().prepare("SELECT COALESCE(SUM(size), 0) AS n FROM documents WHERE user_id = ? AND deleted_at IS NULL AND id != ?").get(userId, exceptDoc) as { n: number }
  ).n;
}

/**
 * A document's copy: new, or its content, name or folder updated. `fileName` carries title and
 * format. Only text documents (what the reading view opens), within the account's quota.
 */
export async function publishDocument(user: User, rawId: unknown, rawFolderId: unknown, rawFileName: unknown, bytes: Buffer) {
  requireDevice(user);
  const id = requireId(rawId);
  const folderId = requireId(rawFolderId);
  if (typeof rawFileName !== "string") throw badRequest("Falta el nombre del archivo");
  const { title, ext } = splitName(cleanName(rawFileName));
  if (!EDITABLE.has(ext)) throw badRequest("Solo se muestran documentos de texto");
  if (bytes.length === 0) throw badRequest("El documento está vacío");
  if (bytes.length > config.maxUploadBytes) throw new HttpError(413, "too_large", "El documento es demasiado grande para mostrarlo");
  if (publishedBytes(user.id, id) + bytes.length > config.publishedQuotaBytes) {
    throw new HttpError(413, "quota", `Lo que mostrás en tu perfil supera los ${Math.round(config.publishedQuotaBytes / 1048576)} MB permitidos`);
  }
  return serialized(`doc:${id}`, async () => {
    const folder = ownedFolder(user, folderId);
    if (!folder || folder.deleted_at) throw notFound("Primero hay que mostrar su carpeta");
    const ws = await ensureWorkspace(user);
    const row = ownedDoc(user, id);
    const t = now();
    const name = `${title}.${ext}`;
    if (!row) {
      const remote = await ws.storage.createFile(name, mimeFor(ext), bytes, folder.remote_id, { wsRole: "document", wsId: id });
      db()
        .prepare(
          `INSERT INTO documents (id, user_id, folder_id, title, ext, mime, remote_id, remote_revision, size, content_version, sort_index, created_at, updated_at, content_updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
        )
        .run(id, user.id, folderId, title, ext, mimeFor(ext), remote.id, remote.revision, remote.size, t, t, t);
    } else if (row.deleted_at) {
      // Shown again: a new copy, the same row (so its comments come back with it).
      const remote = await ws.storage.createFile(name, mimeFor(ext), bytes, folder.remote_id, { wsRole: "document", wsId: id });
      transaction(() => {
        db()
          .prepare(
            `UPDATE documents SET folder_id = ?, title = ?, ext = ?, mime = ?, remote_id = ?, remote_revision = ?, size = ?, content_version = content_version + 1,
               content_updated_at = ?, updated_at = ?, deleted_at = NULL, cover_remote_id = NULL, cover_mime = NULL, cover_updated_at = NULL WHERE id = ?`,
          )
          .run(folderId, title, ext, mimeFor(ext), remote.id, remote.revision, remote.size, t, t, id);
      });
    } else {
      if (row.folder_id !== folderId) await ws.storage.move(row.remote_id, folder.remote_id, ownedFolder(user, row.folder_id)?.remote_id ?? ws.rootId).catch(() => undefined);
      const updated = await ws.storage.updateContent(row.remote_id, bytes, mimeFor(ext), name);
      db()
        .prepare(
          `UPDATE documents SET folder_id = ?, title = ?, ext = ?, mime = ?, remote_revision = ?, size = ?, content_version = content_version + 1,
             content_updated_at = ?, updated_at = ? WHERE id = ?`,
        )
        .run(folderId, title, ext, mimeFor(ext), updated.revision, updated.size, t, t, id);
    }
    return { id, folderId, title, ext };
  });
}

/** Withdraws a document's copy. Its comments stay, and come back if it is shown again. */
export async function unpublishDocument(user: User, rawId: unknown) {
  requireDevice(user);
  const id = requireId(rawId);
  await serialized(`doc:${id}`, async () => {
    const row = ownedDoc(user, id);
    if (!row || row.deleted_at) return;
    const ws = await ensureWorkspace(user);
    await ws.storage.trash(row.remote_id).catch(() => undefined);
    db().prepare("UPDATE documents SET deleted_at = ? WHERE id = ?").run(now(), id);
  });
}

/** The cover of a shown folder or document (the profile and Favoritos show it). */
export async function publishCover(user: User, kind: "folder" | "document", rawId: unknown, bytes: Buffer | null, mime: string) {
  requireDevice(user);
  const id = requireId(rawId);
  const row = kind === "folder" ? ownedFolder(user, id) : ownedDoc(user, id);
  if (!row || row.deleted_at) throw notFound("Eso no está en tu perfil");
  if (bytes) await setCover(user, kind, id, bytes, mime);
  else await removeCover(user, kind, id);
}
