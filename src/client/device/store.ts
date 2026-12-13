import { blankDocxBytes } from "@/server/docx-template";
import { APP_EDITED, EDITABLE, KEEPS_EVERYTHING, STORABLE, cleanName, docKind, mimeFor, splitName } from "@/server/formats";
import { PIZARRA_EXT, blankPizarraBytes, parsePizarra } from "@/shared/pizarra";
import { TIERLIST_EXT, blankTierlistBytes, unpackTierlist } from "@/shared/tierlist";
import type { DocumentDTO, FolderDTO, RevisionDTO, SortMode } from "@/shared/types";

/**
 * The library of someone who keeps their documents on their own computer (online mode, «Esta
 * PC»): a folder they chose, read and written by their browser (File System Access API), or the
 * browser's own private folder when it can't open one.
 *
 * On disk it is what it looks like: one sub-folder per folder of the app and the documents inside
 * as ordinary files (.docx, .odt…), which the person can open, copy or back up as they are. The
 * app's own data lives in `.mi-espacio/`: biblioteca.json (ids, order, covers, versions), the
 * covers, earlier versions of each document and a recycle bin (nothing is deleted for good).
 * Folders and files added or removed outside the app are noticed the next time it lists them.
 *
 * It answers like the server's library (workspace.ts): the same shapes, the same errors, so the
 * pages don't know where the documents are. The service worker (sw.ts) routes the requests here.
 */

// ---------- the parts of the File System Access API it uses (so tests can provide their own) ----------

export interface FileLike {
  size: number;
  lastModified: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}
export interface WritableLike {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}
export interface FileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<FileLike>;
  createWritable(): Promise<WritableLike>;
}
export interface DirHandleLike {
  readonly kind: "directory";
  readonly name: string;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirHandleLike>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  values(): AsyncIterable<DirHandleLike | FileHandleLike>;
}

export class DeviceError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

const notFound = (message: string) => new DeviceError(404, "not_found", message);
const badRequest = (message: string) => new DeviceError(400, "bad_request", message);

// ---------- what biblioteca.json keeps ----------

interface CoverRef {
  file: string;
  mime: string;
  updatedAt: number;
}

interface MFolder {
  name: string;
  /** Its sub-folder's name on disk. */
  dir: string;
  sort: number;
  cover: CoverRef | null;
  /** The cover the profile shows (its time), when the folder is shown. */
  publishedCover?: number | null;
  createdAt: number;
  updatedAt: number;
}

interface MDoc {
  folderId: string;
  /** Its file's name on disk, inside the folder's sub-folder. */
  file: string;
  title: string;
  ext: string;
  sort: number;
  cover: CoverRef | null;
  /** Grows with every save (the editor sends the one it opened: optimistic concurrency). */
  version: number;
  size: number;
  /** The file's modification time after the app's last write or look: a different one means it changed outside. */
  fileModified: number;
  createdAt: number;
  updatedAt: number;
  contentUpdatedAt: number;
  lastOpenedAt: number | null;
  /** When an earlier version was last kept (see saveContent). */
  keptAt: number | null;
  /** The version whose copy the profile shows (src/client/device/publisher.ts). */
  publishedVersion: number | null;
  /** The cover the profile shows with it (its time). */
  publishedCover?: number | null;
}

interface Manifest {
  version: 1;
  folders: Record<string, MFolder>;
  docs: Record<string, MDoc>;
  prefs: Record<string, string>;
}

const APP_DIR = ".mi-espacio";
const MANIFEST = "biblioteca.json";
const MAX_VERSIONS = 30;
const KEEP_EVERY_MS = 10 * 60 * 1000;
const SCAN_EVERY_MS = 1500;

// ---------- small helpers ----------

/** Bytes read from a file (their own ArrayBuffer: what Response and fetch accept). */
export type Bytes = Uint8Array<ArrayBuffer>;

export function newId(): string {
  const b = new Uint8Array(12);
  globalThis.crypto.getRandomValues(b);
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** A name Windows, macOS and Linux all accept for a file or folder. */
export function diskName(raw: string): string {
  let n = raw
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "")
    .slice(0, 120)
    .trim();
  if (!n) n = "Sin título";
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) n = `_${n}`;
  return n;
}

function requireName(raw: unknown, what: string): string {
  if (typeof raw !== "string") throw badRequest(`Falta el nombre de ${what}`);
  const name = cleanName(raw);
  if (!name) throw badRequest(`El nombre de ${what} no puede estar vacío`);
  return name;
}

const validSort = (v: string | null | undefined): v is SortMode => v === "manual" || v === "name" || v === "recent";
const byName = (a: string, b: string) => a.localeCompare(b, "es", { sensitivity: "base" });

async function exists(dir: DirHandleLike, name: string, kind: "file" | "directory"): Promise<boolean> {
  try {
    if (kind === "file") await dir.getFileHandle(name);
    else await dir.getDirectoryHandle(name);
    return true;
  } catch {
    return false;
  }
}

/** `base.ext`, or `base (2).ext`, `base (3).ext`… whichever is free in `dir`. */
async function freeName(dir: DirHandleLike, base: string, ext: string | null, kind: "file" | "directory"): Promise<string> {
  const make = (n: number) => `${base}${n > 1 ? ` (${n})` : ""}${ext ? `.${ext}` : ""}`;
  for (let n = 1; n < 1000; n++) {
    const candidate = make(n);
    if (!(await exists(dir, candidate, kind))) return candidate;
  }
  return make(Date.now());
}

async function readBytes(fh: FileHandleLike): Promise<Bytes> {
  return new Uint8Array(await (await fh.getFile()).arrayBuffer());
}

async function writeBytes(fh: FileHandleLike, bytes: Uint8Array): Promise<FileLike> {
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
  return fh.getFile();
}

function stamp(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

// ---------- the library ----------

export class DeviceStore {
  private manifest: Manifest | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private lastScan = 0;
  private keptSessions = new Set<string>();

  constructor(
    private readonly root: DirHandleLike,
    private readonly clock: () => number = () => Date.now(),
  ) {}

  /** One change at a time: requests can arrive together (autosave, a cover, a list). */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => undefined).then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async appDir(sub?: string): Promise<DirHandleLike> {
    const app = await this.root.getDirectoryHandle(APP_DIR, { create: true });
    return sub ? app.getDirectoryHandle(sub, { create: true }) : app;
  }

  private async load(): Promise<Manifest> {
    if (this.manifest) return this.manifest;
    const app = await this.appDir();
    try {
      const parsed = JSON.parse(new TextDecoder().decode(await readBytes(await app.getFileHandle(MANIFEST)))) as Manifest;
      if (parsed && parsed.version === 1 && parsed.folders && parsed.docs) {
        parsed.prefs ??= {};
        this.manifest = parsed;
        return parsed;
      }
    } catch {
      /* new, or unreadable: start again from what is on disk */
    }
    this.manifest = { version: 1, folders: {}, docs: {}, prefs: {} };
    this.lastScan = 0;
    return this.manifest;
  }

  private async save(): Promise<void> {
    if (!this.manifest) return;
    const app = await this.appDir();
    await writeBytes(await app.getFileHandle(MANIFEST, { create: true }), new TextEncoder().encode(JSON.stringify(this.manifest, null, 1)));
  }

  private async folderDir(f: MFolder): Promise<DirHandleLike> {
    try {
      return await this.root.getDirectoryHandle(f.dir);
    } catch {
      throw new DeviceError(404, "remote_missing", `La carpeta «${f.name}» ya no está en tu PC`);
    }
  }

  private async docFile(d: MDoc): Promise<{ dir: DirHandleLike; fh: FileHandleLike }> {
    const m = await this.load();
    const f = m.folders[d.folderId];
    if (!f) throw notFound("La carpeta del documento no existe");
    const dir = await this.folderDir(f);
    try {
      return { dir, fh: await dir.getFileHandle(d.file) };
    } catch {
      throw new DeviceError(404, "remote_missing", `«${d.file}» ya no está en tu PC`);
    }
  }

  /**
   * Brings biblioteca.json in line with the disk: sub-folders and files added outside the app
   * appear, missing ones go, and a file changed outside the app gets a new version (so an editor
   * that opened the earlier one doesn't overwrite it).
   */
  private async scan(force = false): Promise<Manifest> {
    const m = await this.load();
    const t = this.clock();
    if (!force && t - this.lastScan < SCAN_EVERY_MS) return m;
    this.lastScan = t;
    let changed = false;
    const dirs = new Map<string, DirHandleLike>();
    for await (const e of this.root.values()) {
      if (e.kind === "directory" && !e.name.startsWith(".")) dirs.set(e.name, e as DirHandleLike);
    }
    const knownDirs = new Map(Object.entries(m.folders).map(([id, f]) => [f.dir, id]));
    for (const [id, f] of Object.entries(m.folders)) {
      if (!dirs.has(f.dir)) {
        delete m.folders[id];
        for (const [did, d] of Object.entries(m.docs)) if (d.folderId === id) delete m.docs[did];
        changed = true;
      }
    }
    let sort = Math.max(-1, ...Object.values(m.folders).map((f) => f.sort)) + 1;
    for (const name of [...dirs.keys()].sort(byName)) {
      if (knownDirs.has(name)) continue;
      m.folders[newId()] = { name, dir: name, sort: sort++, cover: null, createdAt: t, updatedAt: t };
      changed = true;
    }
    for (const [fid, f] of Object.entries(m.folders)) {
      const dir = dirs.get(f.dir);
      if (!dir) continue;
      const files = new Map<string, FileHandleLike>();
      for await (const e of dir.values()) {
        if (e.kind === "file" && !e.name.startsWith(".") && !e.name.startsWith("~$") && STORABLE.has(splitName(e.name).ext)) files.set(e.name, e as FileHandleLike);
      }
      const known = new Set<string>();
      for (const [did, d] of Object.entries(m.docs)) {
        if (d.folderId !== fid) continue;
        const fh = files.get(d.file);
        if (!fh) {
          delete m.docs[did];
          changed = true;
          continue;
        }
        known.add(d.file);
        const file = await fh.getFile();
        if (file.lastModified !== d.fileModified || file.size !== d.size) {
          d.version++;
          d.size = file.size;
          d.fileModified = file.lastModified;
          d.contentUpdatedAt = Math.max(d.contentUpdatedAt, file.lastModified);
          d.updatedAt = t;
          changed = true;
        }
      }
      let dsort = Math.max(-1, ...Object.values(m.docs).filter((d) => d.folderId === fid).map((d) => d.sort)) + 1;
      for (const [name, fh] of [...files.entries()].sort(([a], [b]) => byName(a, b))) {
        if (known.has(name)) continue;
        const file = await fh.getFile();
        const { title, ext } = splitName(name);
        m.docs[newId()] = {
          folderId: fid,
          file: name,
          title,
          ext,
          sort: dsort++,
          cover: null,
          version: 1,
          size: file.size,
          fileModified: file.lastModified,
          createdAt: file.lastModified || t,
          updatedAt: t,
          contentUpdatedAt: file.lastModified || t,
          lastOpenedAt: null,
          keptAt: null,
          publishedVersion: null,
        };
        f.updatedAt = t;
        changed = true;
      }
    }
    if (changed) await this.save();
    return m;
  }

  // ---------- DTOs ----------

  private folderDTO(id: string, f: MFolder, m: Manifest): FolderDTO {
    return {
      id,
      name: f.name,
      // Folders kept by the browser (online, on the person's PC) are all on Inicio: no folders inside folders there.
      parentId: null,
      folderCount: 0,
      hasCover: !!f.cover,
      coverVersion: f.cover?.updatedAt ?? null,
      documentCount: Object.values(m.docs).filter((d) => d.folderId === id).length,
      createdAt: f.createdAt,
      updatedAt: f.updatedAt,
    };
  }

  private docDTO(id: string, d: MDoc, m: Manifest): DocumentDTO {
    return {
      id,
      folderId: d.folderId,
      folderName: m.folders[d.folderId]?.name,
      title: d.title,
      ext: d.ext,
      fileName: `${d.title}.${d.ext}`,
      size: d.size,
      editable: EDITABLE.has(d.ext),
      kind: docKind(d.ext),
      keepsFormatting: KEEPS_EVERYTHING.has(d.ext),
      contentVersion: d.version,
      hasCover: !!d.cover,
      coverVersion: d.cover?.updatedAt ?? null,
      createdAt: d.createdAt,
      updatedAt: d.updatedAt,
      contentUpdatedAt: d.contentUpdatedAt,
      lastOpenedAt: d.lastOpenedAt,
    };
  }

  private folder(m: Manifest, id: string): MFolder {
    const f = m.folders[id];
    if (!f) throw notFound("La carpeta no existe");
    return f;
  }

  private doc(m: Manifest, id: string): MDoc {
    const d = m.docs[id];
    if (!d) throw notFound("El documento no existe");
    return d;
  }

  private sortPref(m: Manifest, key: string, requested: string | null): SortMode {
    if (validSort(requested)) {
      m.prefs[key] = requested;
      return requested;
    }
    const stored = m.prefs[key];
    return validSort(stored) ? stored : "manual";
  }

  // ---------- folders ----------

  listFolders(requestedSort: string | null): Promise<{ sort: SortMode; folders: FolderDTO[] }> {
    return this.lock(async () => {
      const m = await this.scan();
      const before = m.prefs["sort.folders"];
      const sort = this.sortPref(m, "sort.folders", requestedSort);
      if (before !== m.prefs["sort.folders"]) await this.save();
      const list = Object.entries(m.folders);
      list.sort(([, a], [, b]) =>
        sort === "name" ? byName(a.name, b.name) : sort === "recent" ? b.updatedAt - a.updatedAt : a.sort - b.sort || a.createdAt - b.createdAt,
      );
      return { sort, folders: list.map(([id, f]) => this.folderDTO(id, f, m)) };
    });
  }

  getFolder(id: string): Promise<FolderDTO> {
    return this.lock(async () => {
      const m = await this.scan();
      return this.folderDTO(id, this.folder(m, id), m);
    });
  }

  createFolder(rawName: unknown): Promise<FolderDTO> {
    return this.lock(async () => {
      const name = requireName(rawName, "la carpeta");
      const m = await this.scan(true);
      const dir = await freeName(this.root, diskName(name), null, "directory");
      await this.root.getDirectoryHandle(dir, { create: true });
      const t = this.clock();
      const id = newId();
      m.folders[id] = { name, dir, sort: Math.max(-1, ...Object.values(m.folders).map((f) => f.sort)) + 1, cover: null, createdAt: t, updatedAt: t };
      await this.save();
      return this.folderDTO(id, m.folders[id], m);
    });
  }

  renameFolder(id: string, rawName: unknown): Promise<FolderDTO> {
    return this.lock(async () => {
      const name = requireName(rawName, "la carpeta");
      const m = await this.scan(true);
      const f = this.folder(m, id);
      const wanted = diskName(name);
      if (wanted !== f.dir) {
        const from = await this.folderDir(f);
        const dir = await freeName(this.root, wanted, null, "directory");
        const to = await this.root.getDirectoryHandle(dir, { create: true });
        for await (const e of from.values()) {
          if (e.kind !== "file") continue;
          await writeBytes(await to.getFileHandle(e.name, { create: true }), await readBytes(e as FileHandleLike));
        }
        await this.root.removeEntry(f.dir, { recursive: true });
        f.dir = dir;
        // Writing copies gives the files new modification times: record them as the app's own.
        for (const d of Object.values(m.docs)) {
          if (d.folderId !== id) continue;
          const file = await (await to.getFileHandle(d.file)).getFile();
          d.fileModified = file.lastModified;
        }
      }
      f.name = name;
      f.updatedAt = this.clock();
      await this.save();
      return this.folderDTO(id, f, m);
    });
  }

  /** Moves the folder to the recycle bin (.mi-espacio/papelera): it can be taken back from there. */
  deleteFolder(id: string): Promise<{ ok: true; docIds: string[] }> {
    return this.lock(async () => {
      const m = await this.scan(true);
      const f = this.folder(m, id);
      const from = await this.folderDir(f);
      const bin = await this.appDir("papelera");
      const to = await bin.getDirectoryHandle(await freeName(bin, diskName(`${stamp(this.clock())} ${f.dir}`), null, "directory"), { create: true });
      for await (const e of from.values()) {
        if (e.kind !== "file") continue;
        await writeBytes(await to.getFileHandle(e.name, { create: true }), await readBytes(e as FileHandleLike));
      }
      await this.root.removeEntry(f.dir, { recursive: true });
      const docIds = Object.entries(m.docs).filter(([, d]) => d.folderId === id).map(([did]) => did);
      for (const did of docIds) {
        await this.dropCover(m.docs[did].cover);
        delete m.docs[did];
      }
      await this.dropCover(f.cover);
      delete m.folders[id];
      await this.save();
      return { ok: true as const, docIds };
    });
  }

  reorderFolders(ids: unknown): Promise<{ ok: true }> {
    return this.lock(async () => {
      if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw badRequest("Orden inválido");
      const m = await this.load();
      (ids as string[]).filter((id) => m.folders[id]).forEach((id, i) => (m.folders[id].sort = i));
      m.prefs["sort.folders"] = "manual";
      await this.save();
      return { ok: true as const };
    });
  }

  // ---------- documents ----------

  listDocuments(folderId: string, requestedSort: string | null): Promise<{ sort: SortMode; documents: DocumentDTO[] }> {
    return this.lock(async () => {
      const m = await this.scan();
      this.folder(m, folderId);
      const key = `sort.docs.${folderId}`;
      const before = m.prefs[key];
      const sort = this.sortPref(m, key, requestedSort);
      if (before !== m.prefs[key]) await this.save();
      const list = Object.entries(m.docs).filter(([, d]) => d.folderId === folderId);
      list.sort(([, a], [, b]) =>
        sort === "name" ? byName(a.title, b.title) : sort === "recent" ? b.contentUpdatedAt - a.contentUpdatedAt : a.sort - b.sort || a.createdAt - b.createdAt,
      );
      return { sort, documents: list.map(([id, d]) => this.docDTO(id, d, m)) };
    });
  }

  allDocuments(): Promise<DocumentDTO[]> {
    return this.lock(async () => {
      const m = await this.scan();
      const list = Object.entries(m.docs);
      list.sort(([, a], [, b]) => (m.folders[a.folderId]?.sort ?? 0) - (m.folders[b.folderId]?.sort ?? 0) || a.sort - b.sort);
      return list.map(([id, d]) => this.docDTO(id, d, m));
    });
  }

  getDocument(id: string): Promise<DocumentDTO> {
    return this.lock(async () => {
      const m = await this.scan();
      return this.docDTO(id, this.doc(m, id), m);
    });
  }

  private async addFile(m: Manifest, folderId: string, title: string, ext: string, bytes: Uint8Array): Promise<string> {
    const f = this.folder(m, folderId);
    const dir = await this.folderDir(f);
    const file = await freeName(dir, diskName(title), ext, "file");
    const written = await writeBytes(await dir.getFileHandle(file, { create: true }), bytes);
    const t = this.clock();
    const id = newId();
    m.docs[id] = {
      folderId,
      file,
      title,
      ext,
      sort: Math.max(-1, ...Object.values(m.docs).filter((d) => d.folderId === folderId).map((d) => d.sort)) + 1,
      cover: null,
      version: 1,
      size: written.size,
      fileModified: written.lastModified,
      createdAt: t,
      updatedAt: t,
      contentUpdatedAt: t,
      lastOpenedAt: null,
      keptAt: null,
      publishedVersion: null,
    };
    f.updatedAt = t;
    await this.save();
    return id;
  }

  createBlankDocument(folderId: string, rawTitle: unknown, kind: unknown = "text"): Promise<DocumentDTO> {
    return this.lock(async () => {
      const title = requireName(rawTitle, "el documento");
      const m = await this.scan(true);
      const id =
        kind === "tierlist"
          ? await this.addFile(m, folderId, title, TIERLIST_EXT, blankTierlistBytes())
          : kind === "pizarra"
            ? await this.addFile(m, folderId, title, PIZARRA_EXT, blankPizarraBytes())
            : await this.addFile(m, folderId, title, "docx", blankDocxBytes(title));
      return this.docDTO(id, m.docs[id], m);
    });
  }

  uploadDocument(folderId: string, rawFileName: string, bytes: Uint8Array): Promise<DocumentDTO> {
    return this.lock(async () => {
      const { title, ext } = splitName(cleanName(rawFileName));
      if (!STORABLE.has(ext)) throw badRequest(`Formato no admitido (.${ext || "?"}). Se aceptan: ${[...STORABLE].join(", ")}`);
      if (bytes.length === 0) throw badRequest("El archivo está vacío");
      if (ext === TIERLIST_EXT) {
        try {
          unpackTierlist(bytes);
        } catch (e) {
          throw badRequest(e instanceof Error ? e.message : "La tierlist está dañada");
        }
      }
      if (ext === PIZARRA_EXT) {
        try {
          parsePizarra(bytes);
        } catch (e) {
          throw badRequest(e instanceof Error ? e.message : "La pizarra está dañada");
        }
      }
      const m = await this.scan(true);
      const id = await this.addFile(m, folderId, title, ext, bytes);
      return this.docDTO(id, m.docs[id], m);
    });
  }

  /** Copies the file under a new name or into another folder, then removes the old one. */
  private async relocate(m: Manifest, d: MDoc, folderId: string, title: string, ext: string): Promise<void> {
    const { dir: fromDir, fh } = await this.docFile(d);
    const toDir = await this.folderDir(this.folder(m, folderId));
    const wanted = `${diskName(title)}.${ext}`;
    if (folderId === d.folderId && wanted === d.file) return;
    const file = folderId === d.folderId && wanted.toLowerCase() === d.file.toLowerCase() ? wanted : await freeName(toDir, diskName(title), ext, "file");
    const bytes = await readBytes(fh);
    if (file.toLowerCase() === d.file.toLowerCase() && folderId === d.folderId) {
      // Only the letter case changes (Windows sees one file): go through a temporary name.
      const tmp = `${d.file}.renombrando`;
      await writeBytes(await toDir.getFileHandle(tmp, { create: true }), bytes);
      await fromDir.removeEntry(d.file);
      const written = await writeBytes(await toDir.getFileHandle(file, { create: true }), bytes);
      await toDir.removeEntry(tmp);
      d.fileModified = written.lastModified;
    } else {
      const written = await writeBytes(await toDir.getFileHandle(file, { create: true }), bytes);
      await fromDir.removeEntry(d.file);
      d.fileModified = written.lastModified;
    }
    d.file = file;
    d.folderId = folderId;
  }

  renameDocument(id: string, rawTitle: unknown): Promise<DocumentDTO> {
    return this.lock(async () => {
      let title = requireName(rawTitle, "el documento");
      const m = await this.scan(true);
      const d = this.doc(m, id);
      if (title.toLowerCase().endsWith(`.${d.ext}`)) title = title.slice(0, -(d.ext.length + 1)).trim() || title;
      await this.relocate(m, d, d.folderId, title, d.ext);
      d.title = title;
      d.updatedAt = this.clock();
      await this.save();
      return this.docDTO(id, d, m);
    });
  }

  moveDocument(id: string, folderId: unknown): Promise<DocumentDTO> {
    return this.lock(async () => {
      if (typeof folderId !== "string") throw badRequest("Falta la carpeta de destino");
      const m = await this.scan(true);
      const d = this.doc(m, id);
      if (d.folderId === folderId) return this.docDTO(id, d, m);
      const from = d.folderId;
      this.folder(m, folderId);
      await this.relocate(m, d, folderId, d.title, d.ext);
      const t = this.clock();
      d.sort = Math.max(-1, ...Object.values(m.docs).filter((x) => x.folderId === folderId && x !== d).map((x) => x.sort)) + 1;
      d.updatedAt = t;
      m.folders[from].updatedAt = t;
      m.folders[folderId].updatedAt = t;
      await this.save();
      return this.docDTO(id, d, m);
    });
  }

  /** Moves the document to the recycle bin (.mi-espacio/papelera). */
  deleteDocument(id: string): Promise<{ ok: true }> {
    return this.lock(async () => {
      const m = await this.scan(true);
      const d = this.doc(m, id);
      const { dir, fh } = await this.docFile(d);
      const bin = await this.appDir("papelera");
      const name = await freeName(bin, diskName(`${stamp(this.clock())} ${d.title}`), d.ext, "file");
      await writeBytes(await bin.getFileHandle(name, { create: true }), await readBytes(fh));
      await dir.removeEntry(d.file);
      await this.dropCover(d.cover);
      delete m.docs[id];
      await this.save();
      return { ok: true as const };
    });
  }

  reorderDocuments(folderId: string, ids: unknown): Promise<{ ok: true }> {
    return this.lock(async () => {
      if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) throw badRequest("Orden inválido");
      const m = await this.load();
      this.folder(m, folderId);
      (ids as string[]).filter((id) => m.docs[id]?.folderId === folderId).forEach((id, i) => (m.docs[id].sort = i));
      m.prefs[`sort.docs.${folderId}`] = "manual";
      await this.save();
      return { ok: true as const };
    });
  }

  // ---------- content, saving, conflicts, history ----------

  readContent(id: string): Promise<{ doc: DocumentDTO; bytes: Bytes; mime: string }> {
    return this.lock(async () => {
      const m = await this.scan();
      const d = this.doc(m, id);
      const { fh } = await this.docFile(d);
      return { doc: this.docDTO(id, d, m), bytes: await readBytes(fh), mime: mimeFor(d.ext) };
    });
  }

  /**
   * Saves new content, never over a newer one: `baseVersion` must be the version the editor opened
   * (or last saved), and the file must not have changed outside the app since; otherwise 409 and
   * the editor keeps its work as a copy. Earlier versions are kept now and then (a new editing
   * session, every 10 minutes, or before most of the text goes) in .mi-espacio/versiones.
   */
  saveContent(id: string, bytes: Uint8Array, opts: { baseVersion: number; fileName?: string; session?: string }): Promise<DocumentDTO> {
    return this.lock(async () => {
      const m = await this.load();
      const d = this.doc(m, id);
      if (!EDITABLE.has(d.ext) && !APP_EDITED.has(d.ext) && !opts.fileName) throw badRequest("Este formato no se edita en la aplicación");
      if (bytes.length === 0) throw badRequest("El editor envió un archivo vacío");
      if (d.ext === TIERLIST_EXT) {
        try {
          unpackTierlist(bytes);
        } catch (e) {
          throw badRequest(e instanceof Error ? e.message : "La tierlist llegó dañada");
        }
      }
      if (d.ext === PIZARRA_EXT) {
        try {
          parsePizarra(bytes);
        } catch (e) {
          throw badRequest(e instanceof Error ? e.message : "La pizarra llegó dañada");
        }
      }
      if (opts.baseVersion !== d.version) {
        throw new DeviceError(409, "conflict", "Otra sesión guardó este documento después de que lo abriste", { currentVersion: d.version, reason: "version" });
      }
      const { dir, fh } = await this.docFile(d);
      const before = await fh.getFile();
      if (before.lastModified !== d.fileModified || before.size !== d.size) {
        d.version++;
        d.size = before.size;
        d.fileModified = before.lastModified;
        await this.save();
        throw new DeviceError(409, "conflict", "El archivo cambió fuera de la aplicación", { currentVersion: d.version, reason: "remote" });
      }
      const t = this.clock();
      const sessionKey = opts.session ? `${opts.session}:${id}` : null;
      const newSession = !!sessionKey && !this.keptSessions.has(sessionKey);
      const shrinks = d.size > 2048 && bytes.length < d.size * 0.3;
      if (newSession || shrinks || t - (d.keptAt ?? 0) > KEEP_EVERY_MS) {
        await this.keepVersion(id, d, await readBytes(fh), before.lastModified || t);
        d.keptAt = t;
        if (sessionKey) this.keptSessions.add(sessionKey);
      }
      let target = fh;
      if (opts.fileName) {
        const parsed = splitName(cleanName(opts.fileName));
        if (parsed.ext && parsed.ext !== d.ext) {
          // «Guardar como» another format: a file with the new extension replaces the old one.
          if (!EDITABLE.has(parsed.ext) || APP_EDITED.has(d.ext)) throw badRequest(`El editor guardó en un formato no admitido (.${parsed.ext})`);
          const file = await freeName(dir, diskName(parsed.title), parsed.ext, "file");
          target = await dir.getFileHandle(file, { create: true });
          await dir.removeEntry(d.file).catch(() => undefined);
          d.file = file;
          d.ext = parsed.ext;
          d.title = parsed.title;
        }
      }
      const written = await writeBytes(target, bytes);
      d.version++;
      d.size = written.size;
      d.fileModified = written.lastModified;
      d.contentUpdatedAt = t;
      d.updatedAt = t;
      const f = m.folders[d.folderId];
      if (f) f.updatedAt = t;
      await this.save();
      return this.docDTO(id, d, m);
    });
  }

  private async keepVersion(id: string, d: MDoc, bytes: Uint8Array, when: number): Promise<void> {
    const dir = await (await this.appDir("versiones")).getDirectoryHandle(id, { create: true });
    await writeBytes(await dir.getFileHandle(`${when}.${d.ext}`, { create: true }), bytes);
    const all: string[] = [];
    for await (const e of dir.values()) if (e.kind === "file") all.push(e.name);
    all.sort((a, b) => Number.parseInt(b) - Number.parseInt(a));
    for (const old of all.slice(MAX_VERSIONS)) await dir.removeEntry(old).catch(() => undefined);
  }

  /** Work that couldn't be saved over a newer version: a new document next to the original. */
  conflictCopy(id: string, bytes: Uint8Array, rawFileName?: string): Promise<DocumentDTO> {
    return this.lock(async () => {
      const m = await this.load();
      const d = this.doc(m, id);
      const ext = rawFileName ? splitName(cleanName(rawFileName)).ext || d.ext : d.ext;
      const when = stamp(this.clock()).replace(/\./g, "-");
      const nid = await this.addFile(m, d.folderId, `${d.title} (copia en conflicto ${when})`, ext, bytes);
      return this.docDTO(nid, m.docs[nid], m);
    });
  }

  /** An export from the editor (PDF, Markdown…), next to the document; replaces an earlier one of the same name. */
  storeExport(id: string, rawFileName: string, bytes: Uint8Array): Promise<DocumentDTO> {
    return this.lock(async () => {
      const m = await this.load();
      const d = this.doc(m, id);
      const { title, ext } = splitName(cleanName(rawFileName));
      if (!STORABLE.has(ext)) throw badRequest(`Formato de exportación no admitido (.${ext})`);
      const existing = Object.entries(m.docs).find(([did, x]) => did !== id && x.folderId === d.folderId && x.title === title && x.ext === ext);
      if (!existing) {
        const nid = await this.addFile(m, d.folderId, title, ext, bytes);
        return this.docDTO(nid, m.docs[nid], m);
      }
      const [eid, e] = existing;
      const { fh } = await this.docFile(e);
      const written = await writeBytes(fh, bytes);
      const t = this.clock();
      e.version++;
      e.size = written.size;
      e.fileModified = written.lastModified;
      e.contentUpdatedAt = t;
      e.updatedAt = t;
      await this.save();
      return this.docDTO(eid, e, m);
    });
  }

  listRevisions(id: string): Promise<RevisionDTO[]> {
    return this.lock(async () => {
      const m = await this.load();
      this.doc(m, id);
      const out: RevisionDTO[] = [];
      let dir: DirHandleLike;
      try {
        dir = await (await this.appDir("versiones")).getDirectoryHandle(id);
      } catch {
        return out;
      }
      for await (const e of dir.values()) {
        if (e.kind !== "file") continue;
        const file = await (e as FileHandleLike).getFile();
        out.push({ id: e.name, modifiedTime: Number.parseInt(e.name) || file.lastModified, size: file.size, keepForever: false });
      }
      return out.sort((a, b) => b.modifiedTime - a.modifiedTime);
    });
  }

  private async revisionBytes(id: string, rev: string): Promise<Bytes> {
    if (!/^\d{10,16}\.[a-z0-9]{1,8}$/.test(rev)) throw notFound("Esa versión no existe");
    try {
      const dir = await (await this.appDir("versiones")).getDirectoryHandle(id);
      return await readBytes(await dir.getFileHandle(rev));
    } catch {
      throw notFound("Esa versión no existe");
    }
  }

  revisionContent(id: string, rev: string): Promise<{ doc: DocumentDTO; bytes: Bytes; mime: string }> {
    return this.lock(async () => {
      const m = await this.load();
      const d = this.doc(m, id);
      return { doc: this.docDTO(id, d, m), bytes: await this.revisionBytes(id, rev), mime: mimeFor(d.ext) };
    });
  }

  /** Restoring writes the earlier content as the newest version; the current one is kept first. */
  async restoreRevision(id: string, rev: string): Promise<DocumentDTO> {
    const { bytes, version } = await this.lock(async () => {
      const m = await this.load();
      const d = this.doc(m, id);
      const old = await this.revisionBytes(id, rev);
      const { fh } = await this.docFile(d);
      await this.keepVersion(id, d, await readBytes(fh), this.clock());
      d.keptAt = this.clock();
      await this.save();
      return { bytes: old, version: d.version };
    });
    return this.saveContent(id, bytes, { baseVersion: version });
  }

  /** Opening it in the editor: it becomes recent. Only this browser edits it, so nobody else has it open. */
  markOpened(id: string): Promise<{ doc: DocumentDTO; otherEditor: null }> {
    return this.lock(async () => {
      const m = await this.scan();
      const d = this.doc(m, id);
      d.lastOpenedAt = this.clock();
      await this.save();
      return { doc: this.docDTO(id, d, m), otherEditor: null };
    });
  }

  heartbeat(id: string): Promise<{ takenOver: false; label: null; contentVersion: number }> {
    return this.lock(async () => {
      const m = await this.load();
      return { takenOver: false as const, label: null, contentVersion: this.doc(m, id).version };
    });
  }

  // ---------- covers ----------

  private async dropCover(c: CoverRef | null): Promise<void> {
    if (!c) return;
    await (await this.appDir("portadas")).removeEntry(c.file).catch(() => undefined);
  }

  coverContent(kind: "folder" | "document", id: string): Promise<{ bytes: Bytes; mime: string; etag: string }> {
    return this.lock(async () => {
      const m = await this.load();
      const c = kind === "folder" ? this.folder(m, id).cover : this.doc(m, id).cover;
      if (!c) throw notFound("Sin portada");
      try {
        const bytes = await readBytes(await (await this.appDir("portadas")).getFileHandle(c.file));
        return { bytes, mime: c.mime, etag: `"${id}-${c.updatedAt}"` };
      } catch {
        throw notFound("Sin portada");
      }
    });
  }

  setCover(kind: "folder" | "document", id: string, bytes: Uint8Array, mime: string): Promise<{ ok: true }> {
    return this.lock(async () => {
      const ext = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/avif": "avif" }[mime];
      if (!ext) throw badRequest("La portada tiene que ser una imagen (WebP, JPEG, PNG, GIF o AVIF)");
      if (bytes.length > 8 * 1024 * 1024) throw new DeviceError(413, "too_large", "La imagen de portada supera los 8 MB");
      const m = await this.load();
      const target = kind === "folder" ? this.folder(m, id) : this.doc(m, id);
      await this.dropCover(target.cover);
      const file = `${kind}-${id}.${ext}`;
      await writeBytes(await (await this.appDir("portadas")).getFileHandle(file, { create: true }), bytes);
      const t = this.clock();
      target.cover = { file, mime, updatedAt: t };
      target.updatedAt = t;
      await this.save();
      return { ok: true as const };
    });
  }

  removeCover(kind: "folder" | "document", id: string): Promise<{ ok: true }> {
    return this.lock(async () => {
      const m = await this.load();
      const target = kind === "folder" ? this.folder(m, id) : this.doc(m, id);
      await this.dropCover(target.cover);
      target.cover = null;
      target.updatedAt = this.clock();
      await this.save();
      return { ok: true as const };
    });
  }

  // ---------- recents, search ----------

  recent(limit: number): Promise<{ documents: DocumentDTO[] }> {
    return this.lock(async () => {
      const m = await this.scan();
      const list = Object.entries(m.docs).sort(([, a], [, b]) => Math.max(b.lastOpenedAt ?? 0, b.contentUpdatedAt) - Math.max(a.lastOpenedAt ?? 0, a.contentUpdatedAt));
      return { documents: list.slice(0, limit).map(([id, d]) => this.docDTO(id, d, m)) };
    });
  }

  /** By name (folders and documents). The text inside documents isn't indexed on the PC. */
  search(raw: string, content: boolean): Promise<{ folders: FolderDTO[]; documents: DocumentDTO[]; contentSearch: "unavailable" | "skipped" }> {
    return this.lock(async () => {
      const q = raw.trim().toLowerCase().slice(0, 100);
      const m = await this.scan();
      if (!q) return { folders: [], documents: [], contentSearch: "skipped" as const };
      const folders = Object.entries(m.folders)
        .filter(([, f]) => f.name.toLowerCase().includes(q))
        .sort(([, a], [, b]) => byName(a.name, b.name))
        .slice(0, 50)
        .map(([id, f]) => this.folderDTO(id, f, m));
      const documents = Object.entries(m.docs)
        .filter(([, d]) => `${d.title}.${d.ext}`.toLowerCase().includes(q))
        .sort(([, a], [, b]) => b.contentUpdatedAt - a.contentUpdatedAt)
        .slice(0, 100)
        .map(([id, d]) => this.docDTO(id, d, m));
      return { folders, documents, contentSearch: content ? ("unavailable" as const) : ("skipped" as const) };
    });
  }

  /** Re-reads the folder now (folders and files added, removed or changed outside the app). */
  rescan(): Promise<{ checked: number; renamed: number; removed: number; changed: number; imported: number }> {
    return this.lock(async () => {
      const m = await this.load();
      const before = new Set([...Object.keys(m.folders), ...Object.keys(m.docs)]);
      const versions = new Map(Object.entries(m.docs).map(([id, d]) => [id, d.version]));
      await this.scan(true);
      const after = new Set([...Object.keys(m.folders), ...Object.keys(m.docs)]);
      let changed = 0;
      for (const [id, v] of versions) if (m.docs[id] && m.docs[id].version !== v) changed++;
      return {
        checked: after.size,
        renamed: 0,
        removed: [...before].filter((x) => !after.has(x)).length,
        changed,
        imported: [...after].filter((x) => !before.has(x)).length,
      };
    });
  }

  // ---------- for the profile (publisher.ts) ----------

  /** Everything the profile's copies are compared with: names, versions, covers and what was sent. */
  profileView(): Promise<ProfileView> {
    return this.lock(async () => {
      const m = await this.scan(true);
      return {
        folders: Object.entries(m.folders).map(([id, f]) => ({
          id,
          name: f.name,
          sort: f.sort,
          coverAt: f.cover?.updatedAt ?? null,
          publishedCover: f.publishedCover ?? null,
        })),
        docs: Object.entries(m.docs).map(([id, d]) => ({
          id,
          folderId: d.folderId,
          title: d.title,
          ext: d.ext,
          editable: EDITABLE.has(d.ext),
          version: d.version,
          publishedVersion: d.publishedVersion,
          coverAt: d.cover?.updatedAt ?? null,
          publishedCover: d.publishedCover ?? null,
        })),
      };
    });
  }

  /**
   * Records what the profile shows now: the version of a document's copy, the cover sent (its
   * time), or null when withdrawn. `undefined` leaves that part as it was.
   */
  markPublished(kind: "folder" | "document", id: string, what: { version?: number | null; cover?: number | null }): Promise<void> {
    return this.lock(async () => {
      const m = await this.load();
      if (kind === "folder") {
        const f = m.folders[id];
        if (!f || what.cover === undefined) return;
        f.publishedCover = what.cover;
      } else {
        const d = m.docs[id];
        if (!d) return;
        if (what.version !== undefined) d.publishedVersion = what.version;
        if (what.cover !== undefined) d.publishedCover = what.cover;
      }
      await this.save();
    });
  }
}

export interface ProfileView {
  folders: { id: string; name: string; sort: number; coverAt: number | null; publishedCover: number | null }[];
  docs: {
    id: string;
    folderId: string;
    title: string;
    ext: string;
    editable: boolean;
    version: number;
    publishedVersion: number | null;
    coverAt: number | null;
    publishedCover: number | null;
  }[];
}
