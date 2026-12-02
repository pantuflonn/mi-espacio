import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config";
import { randomId } from "./crypto";
import { db, now, transaction } from "./db";
import { blankDocx } from "./docx-template";
import { EDITABLE, KEEPS_EVERYTHING, STORABLE, cleanName, isEmptyDocument, mimeFor, splitName } from "./formats";
import { HttpError, badRequest, notFound } from "./http";
import type { User } from "./session";
import { storageFor } from "./storage";
import { driveOnly, driveStorage, followDocument, followFolder, schedulePush, storageDTO } from "./mirror";
import { pcFolderCreated, pcPickUp } from "./pc-folder";
import { publishSoonIfAny } from "./cloud/publish";
import type { RemoteFile, StorageProvider } from "./storage/types";
import type { DocumentDTO, FolderDTO, RevisionDTO, SortMode } from "@/shared/types";
import { LOCAL_IMAGE_MAX_BYTES, megabytes } from "@/shared/limits";

/**
 * The workspace: folders and documents, kept in Google Drive (content, covers) with their
 * organisation in the auxiliary database. Every change goes to Drive first; the database is
 * updated only once Drive accepted it, so the two never disagree about what exists.
 *
 * Drive layout (all created by the app, so the `drive.file` scope covers them):
 *   <DRIVE_ROOT_FOLDER_NAME>/            appProperties wsRole=root
 *     _portadas/                         wsRole=covers   (cover images)
 *     <one Drive folder per app folder>/ wsRole=folder, wsId, wsSort, wsCover
 *       <documents>                      wsRole=document, wsId, wsSort, wsCover
 * The appProperties let the app rebuild its database from Drive alone (`importFromRemote`).
 */

// ---------- rows and DTOs ----------

interface FolderRow {
  id: string;
  user_id: string;
  name: string;
  remote_id: string;
  cover_remote_id: string | null;
  cover_mime: string | null;
  cover_updated_at: number | null;
  sort_index: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  doc_count?: number;
}

interface DocRow {
  id: string;
  user_id: string;
  folder_id: string;
  title: string;
  ext: string;
  mime: string;
  remote_id: string;
  remote_revision: string | null;
  size: number;
  content_version: number;
  cover_remote_id: string | null;
  cover_mime: string | null;
  cover_updated_at: number | null;
  sort_index: number;
  created_at: number;
  updated_at: number;
  content_updated_at: number;
  last_opened_at: number | null;
  editing_session: string | null;
  editing_label: string | null;
  editing_heartbeat_at: number | null;
  deleted_at: number | null;
  storage_choice: string;
  drive_id: string | null;
  drive_revision: string | null;
  drive_version: number | null;
  drive_status: string | null;
  drive_error: string | null;
  drive_synced_at: number | null;
  folder_name?: string;
}

function folderDTO(r: FolderRow): FolderDTO {
  return {
    id: r.id,
    name: r.name,
    hasCover: !!r.cover_remote_id,
    coverVersion: r.cover_updated_at,
    documentCount: r.doc_count ?? 0,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function docDTO(r: DocRow): DocumentDTO {
  return {
    id: r.id,
    folderId: r.folder_id,
    folderName: r.folder_name,
    title: r.title,
    ext: r.ext,
    fileName: `${r.title}.${r.ext}`,
    size: r.size,
    editable: EDITABLE.has(r.ext),
    keepsFormatting: KEEPS_EVERYTHING.has(r.ext),
    contentVersion: r.content_version,
    hasCover: !!r.cover_remote_id,
    coverVersion: r.cover_updated_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    contentUpdatedAt: r.content_updated_at,
    lastOpenedAt: r.last_opened_at,
    storage: storageDTO(r),
  };
}

// ---------- small helpers ----------

const locks = new Map<string, Promise<unknown>>();

/** Runs `fn` after any earlier call with the same key has finished (one save per document at a time). */
export async function serialized<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  try {
    return await run;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

function getFolderRow(userId: string, id: string): FolderRow {
  const row = db().prepare("SELECT * FROM folders WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(id, userId) as FolderRow | undefined;
  if (!row) throw notFound("La carpeta no existe");
  return row;
}

function getDocRow(userId: string, id: string): DocRow {
  const row = db()
    .prepare("SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id WHERE d.id = ? AND d.user_id = ? AND d.deleted_at IS NULL")
    .get(id, userId) as DocRow | undefined;
  if (!row) throw notFound("El documento no existe");
  return row;
}

/**
 * Where the document's content is read and saved: this PC's store (or Drive, in Drive mode), or
 * the user's Drive for a document kept only there (local mode, «Solo en Drive»).
 */
async function contentStore(user: User, row: DocRow): Promise<{ storage: StorageProvider; id: string; viaDrive: boolean; revision: string | null }> {
  if (driveOnly(row)) return { storage: driveStorage(user.id), id: row.drive_id!, viaDrive: true, revision: row.drive_revision };
  const ws = await ensureWorkspace(user);
  return { storage: ws.storage, id: row.remote_id, viaDrive: false, revision: row.remote_revision };
}

function requireName(raw: unknown, what: string): string {
  if (typeof raw !== "string") throw badRequest(`Falta el nombre de ${what}`);
  const name = cleanName(raw);
  if (!name) throw badRequest(`El nombre de ${what} no puede estar vacío`);
  return name;
}

function nextSort(table: "folders" | "documents", where: string, arg: string): number {
  const row = db().prepare(`SELECT MAX(sort_index) AS m FROM ${table} WHERE ${where} AND deleted_at IS NULL`).get(arg) as { m: number | null };
  return (row.m ?? -1) + 1;
}

function background(label: string, work: () => Promise<unknown>) {
  work().catch((e) => console.warn(`[workspace] ${label}:`, e instanceof Error ? e.message : e));
}

// ---------- workspace root ----------

export interface Workspace {
  storage: StorageProvider;
  rootId: string;
  coversId: string;
}

const ensuring = new Map<string, Promise<Workspace>>();

/** The user's workspace in Drive, created on first use, or found again (and imported) after a new database. */
export function ensureWorkspace(user: User): Promise<Workspace> {
  const storage = storageFor(user.id);
  const row = db().prepare("SELECT * FROM workspaces WHERE user_id = ?").get(user.id) as
    | { provider: string; root_remote_id: string; covers_remote_id: string }
    | undefined;
  if (row && row.provider === storage.kind) return Promise.resolve({ storage, rootId: row.root_remote_id, coversId: row.covers_remote_id });
  const pending = ensuring.get(user.id);
  if (pending) return pending;
  const p = (async () => {
    const roots = (await storage.findByAppProperty("wsRole", "root", true)).sort((a, b) => a.modifiedTime - b.modifiedTime);
    let root: RemoteFile;
    let covers: RemoteFile | undefined;
    if (roots.length > 0) {
      root = roots[0];
      covers = (await storage.findByAppProperty("wsRole", "covers", true)).find((c) => c.parents.includes(root.id));
    } else {
      root = await storage.createFolder(config.driveRootName, null, { wsRole: "root" });
    }
    if (!covers) covers = await storage.createFolder("_portadas", root.id, { wsRole: "covers" });
    db()
      .prepare("INSERT OR REPLACE INTO workspaces (user_id, provider, root_remote_id, covers_remote_id, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(user.id, storage.kind, root.id, covers.id, now());
    const ws = { storage, rootId: root.id, coversId: covers.id };
    if (roots.length > 0) await importFromRemote(user, ws);
    return ws;
  })().finally(() => ensuring.delete(user.id));
  ensuring.set(user.id, p);
  return p;
}

/**
 * Rebuilds the database's folders and documents from the appProperties kept in Drive (a new
 * server, a lost database). Existing rows are kept; only what is missing is added.
 */
export async function importFromRemote(user: User, ws: Workspace): Promise<{ folders: number; documents: number }> {
  let folders = 0;
  let documents = 0;
  const children = await ws.storage.listChildren(ws.rootId);
  const coverFiles = await ws.storage.listChildren(ws.coversId);
  const coverFor = new Map(coverFiles.filter((c) => c.appProperties.wsTarget).map((c) => [c.appProperties.wsTarget, c]));
  for (const f of children.filter((c) => c.appProperties.wsRole === "folder")) {
    let folderId = f.appProperties.wsId;
    const known = db().prepare("SELECT id, user_id FROM folders WHERE remote_id = ? OR id = ?").get(f.id, folderId ?? "") as { id: string; user_id: string } | undefined;
    if (known && known.user_id !== user.id) continue;
    if (!known) {
      folderId = folderId && /^[A-Za-z0-9_-]{6,40}$/.test(folderId) ? folderId : randomId(12);
      const cover = coverFor.get(`folder:${folderId}`);
      db()
        .prepare(
          "INSERT INTO folders (id, user_id, name, remote_id, cover_remote_id, cover_mime, cover_updated_at, sort_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(folderId, user.id, f.name, f.id, cover?.id ?? null, cover?.mimeType ?? null, cover ? cover.modifiedTime : null, Number(f.appProperties.wsSort ?? folders), f.modifiedTime, f.modifiedTime);
      folders++;
    } else {
      folderId = known.id;
    }
    for (const d of (await ws.storage.listChildren(f.id)).filter((c) => c.appProperties.wsRole === "document")) {
      if (db().prepare("SELECT 1 FROM documents WHERE remote_id = ?").get(d.id)) continue;
      const { title, ext } = splitName(d.name);
      if (!STORABLE.has(ext)) continue;
      let docId = d.appProperties.wsId;
      if (!docId || !/^[A-Za-z0-9_-]{6,40}$/.test(docId) || db().prepare("SELECT 1 FROM documents WHERE id = ?").get(docId)) docId = randomId(12);
      const cover = coverFor.get(`document:${d.appProperties.wsId}`);
      db()
        .prepare(
          `INSERT INTO documents (id, user_id, folder_id, title, ext, mime, remote_id, remote_revision, size, content_version, cover_remote_id, cover_mime,
             cover_updated_at, sort_index, created_at, updated_at, content_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(docId, user.id, folderId, title, ext, mimeFor(ext), d.id, d.revision, d.size, cover?.id ?? null, cover?.mimeType ?? null, cover ? cover.modifiedTime : null, Number(d.appProperties.wsSort ?? documents), d.modifiedTime, d.modifiedTime, d.modifiedTime);
      documents++;
    }
  }
  return { folders, documents };
}

/**
 * Re-reads every folder and document from Drive: names changed there are taken, files deleted
 * there are removed here, content changed outside the app is noticed (its revision moves on).
 */
export async function reconcile(user: User): Promise<{ checked: number; renamed: number; removed: number; changed: number; imported: number }> {
  const ws = await ensureWorkspace(user);
  const result = { checked: 0, renamed: 0, removed: 0, changed: 0, imported: 0 };
  const imported = await importFromRemote(user, ws);
  result.imported = imported.folders + imported.documents;
  const folders = db().prepare("SELECT * FROM folders WHERE user_id = ? AND deleted_at IS NULL").all(user.id) as unknown as FolderRow[];
  for (const f of folders) {
    result.checked++;
    try {
      const meta = await ws.storage.getMeta(f.remote_id);
      if (meta.trashed) {
        db().prepare("UPDATE folders SET deleted_at = ? WHERE id = ?").run(now(), f.id);
        db().prepare("UPDATE documents SET deleted_at = ? WHERE folder_id = ? AND deleted_at IS NULL").run(now(), f.id);
        result.removed++;
      } else if (meta.name !== f.name) {
        db().prepare("UPDATE folders SET name = ?, updated_at = ? WHERE id = ?").run(meta.name, now(), f.id);
        result.renamed++;
      }
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        db().prepare("UPDATE folders SET deleted_at = ? WHERE id = ?").run(now(), f.id);
        result.removed++;
      } else throw e;
    }
  }
  const docs = db().prepare("SELECT * FROM documents WHERE user_id = ? AND deleted_at IS NULL").all(user.id) as unknown as DocRow[];
  for (const d of docs) {
    result.checked++;
    try {
      const meta = await ws.storage.getMeta(d.remote_id);
      if (meta.trashed) {
        db().prepare("UPDATE documents SET deleted_at = ? WHERE id = ?").run(now(), d.id);
        result.removed++;
        continue;
      }
      const { title, ext } = splitName(meta.name);
      if (title !== d.title && ext === d.ext) {
        db().prepare("UPDATE documents SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), d.id);
        result.renamed++;
      }
      if (meta.revision && meta.revision !== d.remote_revision) {
        db()
          .prepare("UPDATE documents SET remote_revision = ?, size = ?, content_version = content_version + 1, content_updated_at = ? WHERE id = ?")
          .run(meta.revision, meta.size, meta.modifiedTime || now(), d.id);
        result.changed++;
      }
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) {
        db().prepare("UPDATE documents SET deleted_at = ? WHERE id = ?").run(now(), d.id);
        result.removed++;
      } else throw e;
    }
  }
  return result;
}

// ---------- folders ----------

export function listFolders(user: User, sort: SortMode): FolderDTO[] {
  const order = sort === "name" ? "f.name COLLATE NOCASE ASC" : sort === "recent" ? "f.updated_at DESC" : "f.sort_index ASC, f.created_at ASC";
  const rows = db()
    .prepare(
      `SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.deleted_at IS NULL) AS doc_count
       FROM folders f WHERE f.user_id = ? AND f.deleted_at IS NULL ORDER BY ${order}`,
    )
    .all(user.id) as unknown as FolderRow[];
  return rows.map(folderDTO);
}

export function getFolder(user: User, id: string): FolderDTO {
  const row = db()
    .prepare(
      `SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.deleted_at IS NULL) AS doc_count
       FROM folders f WHERE f.id = ? AND f.user_id = ? AND f.deleted_at IS NULL`,
    )
    .get(id, user.id) as FolderRow | undefined;
  if (!row) throw notFound("La carpeta no existe");
  return folderDTO(row);
}

export async function createFolder(user: User, rawName: unknown): Promise<FolderDTO> {
  const name = requireName(rawName, "la carpeta");
  const ws = await ensureWorkspace(user);
  const id = randomId(12);
  const sort = nextSort("folders", "user_id = ?", user.id);
  const remote = await ws.storage.createFolder(name, ws.rootId, { wsRole: "folder", wsId: id, wsSort: String(sort) });
  const t = now();
  db()
    .prepare("INSERT INTO folders (id, user_id, name, remote_id, sort_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, user.id, name, remote.id, sort, t, t);
  pcFolderCreated(user, id);
  return getFolder(user, id);
}

export async function renameFolder(user: User, id: string, rawName: unknown): Promise<FolderDTO> {
  const name = requireName(rawName, "la carpeta");
  const row = getFolderRow(user.id, id);
  const ws = await ensureWorkspace(user);
  await ws.storage.rename(row.remote_id, name);
  db().prepare("UPDATE folders SET name = ?, updated_at = ? WHERE id = ?").run(name, now(), id);
  followFolder(user, id, "rename");
  return getFolder(user, id);
}

/** Moves the folder, its documents and its covers to Drive's trash (recoverable there for 30 days). */
export async function deleteFolder(user: User, id: string): Promise<void> {
  const row = getFolderRow(user.id, id);
  const ws = await ensureWorkspace(user);
  await ws.storage.trash(row.remote_id);
  const docs = db().prepare("SELECT id, cover_remote_id FROM documents WHERE folder_id = ? AND deleted_at IS NULL").all(id) as unknown as DocRow[];
  const t = now();
  transaction(() => {
    db().prepare("UPDATE folders SET deleted_at = ? WHERE id = ?").run(t, id);
    db().prepare("UPDATE documents SET deleted_at = ? WHERE folder_id = ? AND deleted_at IS NULL").run(t, id);
  });
  const covers = [row.cover_remote_id, ...docs.map((d) => d.cover_remote_id)].filter((c): c is string => !!c);
  background("trash covers", () => Promise.all(covers.map((c) => ws.storage.trash(c))));
  followFolder(user, id, "trash");
}

export async function reorderFolders(user: User, ids: unknown): Promise<void> {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw badRequest("Orden inválido");
  const rows = db().prepare("SELECT id, remote_id FROM folders WHERE user_id = ? AND deleted_at IS NULL").all(user.id) as unknown as FolderRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = (ids as string[]).filter((id) => byId.has(id));
  transaction(() => {
    ordered.forEach((id, i) => db().prepare("UPDATE folders SET sort_index = ? WHERE id = ?").run(i, id));
  });
  const ws = await ensureWorkspace(user);
  background("folder order in Drive", () => Promise.all(ordered.map((id, i) => ws.storage.setAppProperties(byId.get(id)!.remote_id, { wsSort: String(i) }))));
  setPreference(user, "sort.folders", "manual");
  publishSoonIfAny(user.id);
}

// ---------- documents ----------

export function listDocuments(user: User, folderId: string, sort: SortMode): DocumentDTO[] {
  getFolderRow(user.id, folderId);
  const order = sort === "name" ? "d.title COLLATE NOCASE ASC" : sort === "recent" ? "d.content_updated_at DESC" : "d.sort_index ASC, d.created_at ASC";
  const rows = db()
    .prepare(`SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id WHERE d.folder_id = ? AND d.user_id = ? AND d.deleted_at IS NULL ORDER BY ${order}`)
    .all(folderId, user.id) as unknown as DocRow[];
  return rows.map(docDTO);
}

export function getDocument(user: User, id: string): DocumentDTO {
  return docDTO(getDocRow(user.id, id));
}

/** Every document of the user, by folder and name (to pick from, e.g. for the profile's showcase). */
export function allDocuments(user: User): DocumentDTO[] {
  const rows = db()
    .prepare(
      `SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id
       WHERE d.user_id = ? AND d.deleted_at IS NULL AND f.deleted_at IS NULL ORDER BY f.sort_index, d.sort_index LIMIT 2000`,
    )
    .all(user.id) as unknown as DocRow[];
  return rows.map(docDTO);
}

/** Recently opened or changed documents: references to the originals, never copies. */
export function recentDocuments(user: User, limit = 12): DocumentDTO[] {
  const rows = db()
    .prepare(
      `SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id
       WHERE d.user_id = ? AND d.deleted_at IS NULL
       ORDER BY MAX(COALESCE(d.last_opened_at, 0), d.content_updated_at) DESC LIMIT ?`,
    )
    .all(user.id, limit) as unknown as DocRow[];
  return rows.map(docDTO);
}

function insertDocument(user: User, folderId: string, title: string, ext: string, remote: RemoteFile, id: string, sort: number): DocumentDTO {
  const t = now();
  db()
    .prepare(
      `INSERT INTO documents (id, user_id, folder_id, title, ext, mime, remote_id, remote_revision, size, content_version, sort_index, created_at, updated_at, content_updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(id, user.id, folderId, title, ext, mimeFor(ext), remote.id, remote.revision, remote.size, sort, t, t, t);
  db().prepare("UPDATE folders SET updated_at = ? WHERE id = ?").run(t, folderId);
  schedulePush(user.id, id);
  return getDocument(user, id);
}

export async function createBlankDocument(user: User, folderId: string, rawTitle: unknown): Promise<DocumentDTO> {
  const title = requireName(rawTitle, "el documento");
  const folder = getFolderRow(user.id, folderId);
  const ws = await ensureWorkspace(user);
  const id = randomId(12);
  const sort = nextSort("documents", "folder_id = ?", folderId);
  const remote = await ws.storage.createFile(`${title}.docx`, mimeFor("docx"), blankDocx(title), folder.remote_id, { wsRole: "document", wsId: id, wsSort: String(sort) });
  return insertDocument(user, folderId, title, "docx", remote, id, sort);
}

export async function uploadDocument(user: User, folderId: string, rawFileName: string, bytes: Buffer): Promise<DocumentDTO> {
  const { title, ext } = splitName(cleanName(rawFileName));
  if (!STORABLE.has(ext)) throw badRequest(`Formato no admitido (.${ext || "?"}). Se aceptan: ${[...STORABLE].join(", ")}`);
  if (bytes.length === 0) throw badRequest("El archivo está vacío");
  const folder = getFolderRow(user.id, folderId);
  const ws = await ensureWorkspace(user);
  const id = randomId(12);
  const sort = nextSort("documents", "folder_id = ?", folderId);
  const remote = await ws.storage.createFile(`${title}.${ext}`, mimeFor(ext), bytes, folder.remote_id, { wsRole: "document", wsId: id, wsSort: String(sort) });
  return insertDocument(user, folderId, title, ext, remote, id, sort);
}

export async function renameDocument(user: User, id: string, rawTitle: unknown): Promise<DocumentDTO> {
  let title = requireName(rawTitle, "el documento");
  const row = getDocRow(user.id, id);
  // The extension is part of the format: renaming "a.docx" to "b.docx" keeps .docx once.
  if (title.toLowerCase().endsWith(`.${row.ext}`)) title = title.slice(0, -(row.ext.length + 1)).trim() || title;
  const store = await contentStore(user, row);
  await store.storage.rename(store.id, `${title}.${row.ext}`);
  db().prepare("UPDATE documents SET title = ?, updated_at = ? WHERE id = ?").run(title, now(), id);
  if (!store.viaDrive) followDocument(user, id, "rename");
  return getDocument(user, id);
}

export async function moveDocument(user: User, id: string, folderId: unknown): Promise<DocumentDTO> {
  if (typeof folderId !== "string") throw badRequest("Falta la carpeta de destino");
  const row = getDocRow(user.id, id);
  if (row.folder_id === folderId) return docDTO(row);
  const from = getFolderRow(user.id, row.folder_id);
  const to = getFolderRow(user.id, folderId);
  const ws = await ensureWorkspace(user);
  const viaDrive = driveOnly(row);
  if (!viaDrive) await ws.storage.move(row.remote_id, to.remote_id, from.remote_id);
  const sort = nextSort("documents", "folder_id = ?", folderId);
  const t = now();
  db().prepare("UPDATE documents SET folder_id = ?, sort_index = ?, updated_at = ? WHERE id = ?").run(folderId, sort, t, id);
  db().prepare("UPDATE folders SET updated_at = ? WHERE id IN (?, ?)").run(t, from.id, to.id);
  if (!viaDrive) background("doc order in Drive", () => ws.storage.setAppProperties(row.remote_id, { wsSort: String(sort) }));
  followDocument(user, id, "move");
  return getDocument(user, id);
}

export async function deleteDocument(user: User, id: string): Promise<void> {
  const row = getDocRow(user.id, id);
  const ws = await ensureWorkspace(user);
  const store = await contentStore(user, row);
  await store.storage.trash(store.id);
  db().prepare("UPDATE documents SET deleted_at = ? WHERE id = ?").run(now(), id);
  if (row.cover_remote_id) background("trash cover", () => ws.storage.trash(row.cover_remote_id!));
  if (!store.viaDrive) followDocument(user, id, "trash");
}

export async function reorderDocuments(user: User, folderId: string, ids: unknown): Promise<void> {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw badRequest("Orden inválido");
  getFolderRow(user.id, folderId);
  const rows = db().prepare("SELECT id, remote_id FROM documents WHERE folder_id = ? AND deleted_at IS NULL").all(folderId) as unknown as DocRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ordered = (ids as string[]).filter((id) => byId.has(id));
  transaction(() => {
    ordered.forEach((id, i) => db().prepare("UPDATE documents SET sort_index = ? WHERE id = ?").run(i, id));
  });
  const ws = await ensureWorkspace(user);
  background("doc order in Drive", () => Promise.all(ordered.map((id, i) => ws.storage.setAppProperties(byId.get(id)!.remote_id, { wsSort: String(i) }))));
  setPreference(user, `sort.docs.${folderId}`, "manual");
}

// ---------- content, saving, conflicts, history ----------

export async function documentContent(user: User, id: string): Promise<{ doc: DocumentDTO; bytes: Buffer; mime: string }> {
  // Edited in Documentos › Miiseik documentos (with Word, say): that content first.
  await pcPickUp(user, id);
  const row = getDocRow(user.id, id);
  const store = await contentStore(user, row);
  const bytes = await store.storage.download(store.id);
  return { doc: docDTO(row), bytes, mime: row.mime };
}

export interface SaveOptions {
  baseVersion: number;
  /** The file name WordCraft saved under; a different extension makes the document that format (Save As). */
  fileName?: string;
  /** The editor session saving; its first save keeps the pre-edit revision in Drive's history. */
  editorSession?: string;
}

const keptForSession = new Set<string>();

/**
 * Saves new content with optimistic concurrency: `baseVersion` must be the version the editor
 * opened (or last saved). If another session saved since, or the file changed in Drive outside
 * the app, nothing is overwritten and a 409 tells the client to keep its work as a copy.
 */
export function saveContent(user: User, id: string, bytes: Buffer, opts: SaveOptions): Promise<DocumentDTO> {
  return serialized(`doc:${id}`, async () => {
    const row = getDocRow(user.id, id);
    if (!EDITABLE.has(row.ext) && !opts.fileName) throw badRequest("Este formato no se edita en la aplicación");
    if (bytes.length === 0) throw badRequest("El editor envió un archivo vacío");
    if (opts.baseVersion !== row.content_version) {
      throw new HttpError(409, "conflict", "Otra sesión guardó este documento después de que lo abriste", { currentVersion: row.content_version, reason: "version" });
    }
    const store = await contentStore(user, row);
    const meta = await store.storage.getMeta(store.id);
    const inDrive = store.viaDrive || store.storage.kind === "drive";
    if (meta.trashed) throw new HttpError(410, "remote_trashed", inDrive ? "El documento está en la papelera de Google Drive" : "El documento fue eliminado");
    if (store.revision && meta.revision && meta.revision !== store.revision) {
      throw new HttpError(409, "conflict", inDrive ? "El archivo cambió en Google Drive fuera de la aplicación" : "El archivo cambió fuera de la aplicación", { currentVersion: row.content_version, reason: "remote" });
    }
    // Keep the version from before this editing session in Drive's history for good.
    if (opts.editorSession && meta.revision && !keptForSession.has(`${opts.editorSession}:${id}`)) {
      keptForSession.add(`${opts.editorSession}:${id}`);
      await store.storage.keepRevision(store.id, meta.revision).catch((e) => console.warn("[save] keep revision:", e?.message ?? e));
    }
    // A save that leaves the document empty (everything deleted, undone too far): the version it
    // replaces is kept for good, so it can always be restored from Historial.
    if (meta.revision && row.size > 0 && isEmptyDocument(bytes, splitName(opts.fileName ?? `x.${row.ext}`).ext || row.ext)) {
      await store.storage.keepRevision(store.id, meta.revision).catch((e) => console.warn("[save] keep revision:", e?.message ?? e));
    }
    let ext = row.ext;
    let title = row.title;
    let newName: string | undefined;
    if (opts.fileName) {
      const parsed = splitName(cleanName(opts.fileName));
      if (parsed.ext && parsed.ext !== row.ext) {
        if (!EDITABLE.has(parsed.ext)) throw badRequest(`El editor guardó en un formato no admitido (.${parsed.ext})`);
        ext = parsed.ext;
        title = parsed.title;
        newName = `${title}.${ext}`;
      }
    }
    const updated = await store.storage.updateContent(store.id, bytes, mimeFor(ext), newName);
    const t = now();
    if (store.viaDrive) {
      db()
        .prepare(
          `UPDATE documents SET content_version = content_version + 1, drive_revision = ?, drive_version = content_version + 1, drive_status = 'synced',
             drive_error = NULL, drive_synced_at = ?, size = ?, content_updated_at = ?, updated_at = ?, ext = ?, title = ?, mime = ? WHERE id = ?`,
        )
        .run(updated.revision, t, updated.size, t, t, ext, title, mimeFor(ext), id);
    } else {
      db()
        .prepare(
          `UPDATE documents SET content_version = content_version + 1, remote_revision = ?, size = ?, content_updated_at = ?, updated_at = ?,
             ext = ?, title = ?, mime = ? WHERE id = ?`,
        )
        .run(updated.revision, updated.size, t, t, ext, title, mimeFor(ext), id);
      schedulePush(user.id, id);
    }
    db().prepare("UPDATE folders SET updated_at = ? WHERE id = ?").run(t, row.folder_id);
    return getDocument(user, id);
  });
}

/**
 * The document's copy in Documentos › Miiseik documentos was edited outside the app: that content
 * becomes the current version (the one it replaces stays in the history, kept for good).
 */
export function replaceFromPc(user: User, id: string, bytes: Buffer): Promise<DocumentDTO> {
  return serialized(`doc:${id}`, async () => {
    const row = getDocRow(user.id, id);
    const store = await contentStore(user, row);
    if (store.viaDrive) return docDTO(row);
    const meta = await store.storage.getMeta(store.id);
    if (meta.revision) await store.storage.keepRevision(store.id, meta.revision).catch(() => undefined);
    const updated = await store.storage.updateContent(store.id, bytes, row.mime);
    const t = now();
    db()
      .prepare("UPDATE documents SET content_version = content_version + 1, remote_revision = ?, size = ?, content_updated_at = ?, updated_at = ? WHERE id = ?")
      .run(updated.revision, updated.size, t, t, id);
    db().prepare("UPDATE folders SET updated_at = ? WHERE id = ?").run(t, row.folder_id);
    schedulePush(user.id, id);
    return getDocument(user, id);
  });
}

/** Keeps work that couldn't be saved over a newer version: a new document next to the original. */
export async function createConflictCopy(user: User, id: string, bytes: Buffer, rawFileName?: string): Promise<DocumentDTO> {
  const row = getDocRow(user.id, id);
  const ext = rawFileName ? splitName(cleanName(rawFileName)).ext || row.ext : row.ext;
  const stamp = new Date().toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).replace(/[/:]/g, "-");
  return uploadDocument(user, row.folder_id, `${row.title} (copia en conflicto ${stamp}).${ext}`, bytes);
}

/** An export from the editor (PDF, PNG, Markdown…): stored next to the document, replacing an earlier export of the same name. */
export async function storeExport(user: User, id: string, rawFileName: string, bytes: Buffer): Promise<DocumentDTO> {
  const row = getDocRow(user.id, id);
  const { title, ext } = splitName(cleanName(rawFileName));
  if (!STORABLE.has(ext)) throw badRequest(`Formato de exportación no admitido (.${ext})`);
  const existing = db()
    .prepare("SELECT * FROM documents WHERE folder_id = ? AND user_id = ? AND title = ? AND ext = ? AND deleted_at IS NULL AND id != ?")
    .get(row.folder_id, user.id, title, ext, id) as DocRow | undefined;
  if (!existing) return uploadDocument(user, row.folder_id, `${title}.${ext}`, bytes);
  return serialized(`doc:${existing.id}`, async () => {
    const store = await contentStore(user, existing);
    const updated = await store.storage.updateContent(store.id, bytes, mimeFor(ext));
    const t = now();
    db()
      .prepare(
        store.viaDrive
          ? "UPDATE documents SET content_version = content_version + 1, drive_revision = ?, drive_version = content_version + 1, size = ?, content_updated_at = ?, updated_at = ? WHERE id = ?"
          : "UPDATE documents SET content_version = content_version + 1, remote_revision = ?, size = ?, content_updated_at = ?, updated_at = ? WHERE id = ?",
      )
      .run(updated.revision, updated.size, t, t, existing.id);
    if (!store.viaDrive) schedulePush(user.id, existing.id);
    return getDocument(user, existing.id);
  });
}

export async function listRevisions(user: User, id: string): Promise<RevisionDTO[]> {
  const row = getDocRow(user.id, id);
  const store = await contentStore(user, row);
  return (await store.storage.listRevisions(store.id)).sort((a, b) => b.modifiedTime - a.modifiedTime);
}

export async function revisionContent(user: User, id: string, revisionId: string): Promise<{ doc: DocumentDTO; bytes: Buffer; mime: string }> {
  const row = getDocRow(user.id, id);
  const store = await contentStore(user, row);
  return { doc: docDTO(row), bytes: await store.storage.downloadRevision(store.id, revisionId), mime: row.mime };
}

/** Restoring writes the old content as a new version; the current one stays in the history. */
export async function restoreRevision(user: User, id: string, revisionId: string): Promise<DocumentDTO> {
  const row = getDocRow(user.id, id);
  const store = await contentStore(user, row);
  const bytes = await store.storage.downloadRevision(store.id, revisionId);
  const meta = await store.storage.getMeta(store.id);
  if (meta.revision) await store.storage.keepRevision(store.id, meta.revision).catch(() => undefined);
  return saveContent(user, id, bytes, { baseVersion: row.content_version });
}

// ---------- editing sessions (who has the document open) ----------

const EDITING_STALE_MS = 45_000;

export interface EditingState {
  doc: DocumentDTO;
  /** Another editor that had the document open within the last 45 s. */
  otherEditor: { label: string; since: number } | null;
}

export function markOpened(user: User, id: string, editorSession: string, label: string, takeOver: boolean): EditingState {
  const row = getDocRow(user.id, id);
  const t = now();
  const other =
    row.editing_session && row.editing_session !== editorSession && row.editing_heartbeat_at && t - row.editing_heartbeat_at < EDITING_STALE_MS
      ? { label: row.editing_label ?? "otra sesión", since: row.editing_heartbeat_at }
      : null;
  if (!other || takeOver) {
    db()
      .prepare("UPDATE documents SET last_opened_at = ?, editing_session = ?, editing_label = ?, editing_heartbeat_at = ? WHERE id = ?")
      .run(t, editorSession, label.slice(0, 80), t, id);
  } else {
    db().prepare("UPDATE documents SET last_opened_at = ? WHERE id = ?").run(t, id);
  }
  return { doc: getDocument(user, id), otherEditor: takeOver ? null : other };
}

/** Keeps the editing mark alive; reports whether another session has taken the document over. */
export function heartbeat(user: User, id: string, editorSession: string): { takenOver: boolean; label: string | null; contentVersion: number } {
  const row = getDocRow(user.id, id);
  const t = now();
  if (row.editing_session && row.editing_session !== editorSession && row.editing_heartbeat_at && t - row.editing_heartbeat_at < EDITING_STALE_MS) {
    return { takenOver: true, label: row.editing_label, contentVersion: row.content_version };
  }
  db().prepare("UPDATE documents SET editing_session = ?, editing_heartbeat_at = ? WHERE id = ?").run(editorSession, t, id);
  return { takenOver: false, label: null, contentVersion: row.content_version };
}

export function releaseEditing(user: User, id: string, editorSession: string) {
  db().prepare("UPDATE documents SET editing_session = NULL, editing_heartbeat_at = NULL WHERE id = ? AND user_id = ? AND editing_session = ?").run(id, user.id, editorSession);
}

// ---------- covers ----------

const COVER_TYPES: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/avif": "avif" };
/** Covers stay on this PC: any image or GIF (up to 25 MB). What is shown on the profile has its own limit (people.ts). */
const MAX_COVER_BYTES = LOCAL_IMAGE_MAX_BYTES;

export async function setCover(user: User, kind: "folder" | "document", id: string, bytes: Buffer, mime: string): Promise<void> {
  const ext = COVER_TYPES[mime];
  if (!ext) throw badRequest("La portada tiene que ser una imagen (WebP, JPEG, PNG, GIF o AVIF)");
  if (bytes.length > MAX_COVER_BYTES) throw new HttpError(413, "too_large", `La imagen de portada supera los ${megabytes(MAX_COVER_BYTES)}`);
  if (!looksLikeImage(bytes, mime)) throw badRequest("El archivo no es una imagen válida");
  const table = kind === "folder" ? "folders" : "documents";
  const row = (kind === "folder" ? getFolderRow(user.id, id) : getDocRow(user.id, id)) as FolderRow | DocRow;
  const ws = await ensureWorkspace(user);
  let coverId = row.cover_remote_id;
  if (coverId) {
    try {
      await ws.storage.updateContent(coverId, bytes, mime, `${kind}-${id}.${ext}`);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
      coverId = null;
    }
  }
  if (!coverId) {
    coverId = (await ws.storage.createFile(`${kind}-${id}.${ext}`, mime, bytes, ws.coversId, { wsRole: "cover", wsTarget: `${kind}:${id}` })).id;
  }
  db().prepare(`UPDATE ${table} SET cover_remote_id = ?, cover_mime = ?, cover_updated_at = ?, updated_at = ? WHERE id = ?`).run(coverId, mime, now(), now(), id);
  background("cover link in Drive", () => ws.storage.setAppProperties(row.remote_id, { wsCover: coverId }));
  publishSoonIfAny(user.id);
}

export async function removeCover(user: User, kind: "folder" | "document", id: string): Promise<void> {
  const table = kind === "folder" ? "folders" : "documents";
  const row = (kind === "folder" ? getFolderRow(user.id, id) : getDocRow(user.id, id)) as FolderRow | DocRow;
  if (!row.cover_remote_id) return;
  const ws = await ensureWorkspace(user);
  await ws.storage.trash(row.cover_remote_id).catch((e) => {
    if (!(e instanceof HttpError && e.status === 404)) throw e;
  });
  db().prepare(`UPDATE ${table} SET cover_remote_id = NULL, cover_mime = NULL, cover_updated_at = NULL, updated_at = ? WHERE id = ?`).run(now(), id);
  background("cover link in Drive", () => ws.storage.setAppProperties(row.remote_id, { wsCover: null }));
  publishSoonIfAny(user.id);
}

/** Cover bytes, from a disk cache keyed by the cover's Drive id and version (Drive stays the original). */
export async function coverContent(user: User, kind: "folder" | "document", id: string): Promise<{ bytes: Buffer; mime: string; etag: string }> {
  const row = (kind === "folder" ? getFolderRow(user.id, id) : getDocRow(user.id, id)) as FolderRow | DocRow;
  if (!row.cover_remote_id || !row.cover_mime) throw notFound("Sin portada");
  const etag = `"${row.cover_remote_id}-${row.cover_updated_at}"`;
  const cacheFile = path.join(config.dataDir, "cache", "covers", `${row.cover_remote_id}-${row.cover_updated_at}`);
  try {
    return { bytes: await fs.readFile(cacheFile), mime: row.cover_mime, etag };
  } catch {
    /* not cached yet */
  }
  const ws = await ensureWorkspace(user);
  const bytes = await ws.storage.download(row.cover_remote_id);
  await fs.mkdir(path.dirname(cacheFile), { recursive: true });
  await fs.writeFile(cacheFile, bytes).catch(() => undefined);
  return { bytes, mime: row.cover_mime, etag };
}

function looksLikeImage(b: Buffer, mime: string): boolean {
  if (b.length < 12) return false;
  switch (mime) {
    case "image/png":
      return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    case "image/jpeg":
      return b[0] === 0xff && b[1] === 0xd8;
    case "image/gif":
      return b.subarray(0, 4).toString("latin1") === "GIF8";
    case "image/webp":
      return b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP";
    case "image/avif":
      return b.subarray(4, 8).toString("latin1") === "ftyp";
    default:
      return false;
  }
}

// ---------- search and preferences ----------

export async function search(user: User, rawQuery: string, includeContent: boolean): Promise<{ folders: FolderDTO[]; documents: DocumentDTO[]; contentSearch: "done" | "unavailable" | "skipped" }> {
  const q = rawQuery.trim().slice(0, 100);
  if (!q) return { folders: [], documents: [], contentSearch: "skipped" };
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const folders = (
    db()
      .prepare(
        `SELECT f.*, (SELECT COUNT(*) FROM documents d WHERE d.folder_id = f.id AND d.deleted_at IS NULL) AS doc_count
         FROM folders f WHERE f.user_id = ? AND f.deleted_at IS NULL AND f.name LIKE ? ESCAPE '\\' ORDER BY f.name COLLATE NOCASE LIMIT 50`,
      )
      .all(user.id, like) as unknown as FolderRow[]
  ).map(folderDTO);
  const byName = db()
    .prepare(
      `SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id
       WHERE d.user_id = ? AND d.deleted_at IS NULL AND (d.title || '.' || d.ext) LIKE ? ESCAPE '\\' ORDER BY d.content_updated_at DESC LIMIT 100`,
    )
    .all(user.id, like) as unknown as DocRow[];
  const documents = byName.map(docDTO);
  let contentSearch: "done" | "unavailable" | "skipped" = "skipped";
  if (includeContent) {
    const ws = await ensureWorkspace(user);
    const remoteIds = await ws.storage.searchContent(q);
    if (remoteIds === null) contentSearch = "unavailable";
    else {
      contentSearch = "done";
      const seen = new Set(documents.map((d) => d.id));
      for (const rid of remoteIds) {
        const row = db()
          .prepare("SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id WHERE d.remote_id = ? AND d.user_id = ? AND d.deleted_at IS NULL")
          .get(rid, user.id) as DocRow | undefined;
        if (row && !seen.has(row.id)) {
          documents.push(docDTO(row));
          seen.add(row.id);
        }
      }
    }
  }
  return { folders, documents, contentSearch };
}

export function getPreference(user: User, key: string): string | null {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(user.id, key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setPreference(user: User, key: string, value: string) {
  db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, ?, ?)").run(user.id, key, value);
}

export function sortPreference(user: User, key: string, requested: string | null): SortMode {
  const valid = (v: string | null): v is SortMode => v === "manual" || v === "name" || v === "recent";
  if (valid(requested)) {
    setPreference(user, key, requested);
    return requested;
  }
  const stored = getPreference(user, key);
  return valid(stored) ? stored : "manual";
}
