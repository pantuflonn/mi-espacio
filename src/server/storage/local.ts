import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { HttpError } from "../http";
import { FOLDER_MIME, type AppProps, type RemoteFile, type RemoteRevision, type StorageProvider } from "./types";

/**
 * Development backend (STORAGE_MODE=local): the same contract as Google Drive, kept in
 * DATA_DIR/local-drive. Each file is `<id>.bin` plus `<id>.json` metadata; earlier contents are
 * kept as revisions in `<id>.revs/` (the newest 50), like Drive's revision history.
 */
interface Meta extends RemoteFile {
  revisions: RemoteRevision[];
}

const MAX_REVISIONS = 50;

export class LocalStorage implements StorageProvider {
  readonly kind = "local" as const;

  constructor(private readonly dir: string) {
    cleanStaleTemps(dir);
  }

  /** Read-modify-write of one file's metadata, one at a time (Drive does this on its side). */
  private static locks = new Map<string, Promise<unknown>>();
  private mutate<T>(id: string, fn: (meta: Meta) => Promise<T> | T): Promise<T> {
    const key = `${this.dir}:${id}`;
    const prev = LocalStorage.locks.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(async () => {
      const meta = await this.readMeta(id);
      const out = await fn(meta);
      await this.writeMeta(meta);
      return out;
    });
    const tail = run.catch(() => undefined);
    LocalStorage.locks.set(key, tail);
    void tail.then(() => {
      if (LocalStorage.locks.get(key) === tail) LocalStorage.locks.delete(key);
    });
    return run;
  }

  private metaPath(id: string) {
    return path.join(this.dir, `${safe(id)}.json`);
  }
  private binPath(id: string) {
    return path.join(this.dir, `${safe(id)}.bin`);
  }
  private revPath(id: string, rev: string) {
    return path.join(this.dir, `${safe(id)}.revs`, safe(rev));
  }

  private async readMeta(id: string): Promise<Meta> {
    let raw: string;
    try {
      raw = await withRetry(() => fs.readFile(this.metaPath(id), "utf8"));
    } catch (e) {
      // Only a file that isn't there is "missing"; a busy file (Windows) is an ordinary error the
      // client retries, never a reason to treat the document as gone.
      if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new HttpError(404, "remote_missing", "El archivo ya no está en el almacenamiento");
      throw e;
    }
    try {
      return JSON.parse(raw) as Meta;
    } catch {
      throw new HttpError(404, "remote_missing", "El archivo ya no está en el almacenamiento");
    }
  }

  private async writeMeta(meta: Meta) {
    await fs.mkdir(this.dir, { recursive: true });
    await writeAtomic(this.metaPath(meta.id), Buffer.from(JSON.stringify(meta)));
  }

  private strip(meta: Meta): RemoteFile {
    const { revisions: _r, ...file } = meta;
    return file;
  }

  async createFolder(name: string, parentId: string | null, props: AppProps = {}): Promise<RemoteFile> {
    const meta: Meta = {
      id: newId(),
      name,
      mimeType: FOLDER_MIME,
      size: 0,
      revision: null,
      modifiedTime: Date.now(),
      parents: parentId ? [parentId] : [],
      appProperties: clean(props),
      trashed: false,
      revisions: [],
    };
    await this.writeMeta(meta);
    return this.strip(meta);
  }

  async createFile(name: string, mimeType: string, bytes: Buffer, parentId: string, props: AppProps = {}): Promise<RemoteFile> {
    const id = newId();
    const rev = newId();
    await fs.mkdir(path.join(this.dir, `${id}.revs`), { recursive: true });
    await writeAtomic(this.binPath(id), bytes);
    await writeAtomic(this.revPath(id, rev), bytes);
    const meta: Meta = {
      id,
      name,
      mimeType,
      size: bytes.length,
      revision: rev,
      modifiedTime: Date.now(),
      parents: [parentId],
      appProperties: clean(props),
      trashed: false,
      revisions: [{ id: rev, modifiedTime: Date.now(), size: bytes.length, keepForever: false }],
    };
    await this.writeMeta(meta);
    return this.strip(meta);
  }

  async updateContent(id: string, bytes: Buffer, mimeType: string, name?: string): Promise<RemoteFile> {
    return this.mutate(id, async (meta) => {
      const rev = newId();
      await fs.mkdir(path.join(this.dir, `${id}.revs`), { recursive: true });
      await writeAtomic(this.revPath(id, rev), bytes);
      await writeAtomic(this.binPath(id), bytes);
      meta.revisions.push({ id: rev, modifiedTime: Date.now(), size: bytes.length, keepForever: false });
      while (meta.revisions.length > MAX_REVISIONS) {
        const idx = meta.revisions.findIndex((r) => !r.keepForever);
        if (idx < 0 || idx === meta.revisions.length - 1) break;
        const [old] = meta.revisions.splice(idx, 1);
        await fs.rm(this.revPath(id, old.id), { force: true });
      }
      Object.assign(meta, { revision: rev, size: bytes.length, mimeType, modifiedTime: Date.now() });
      if (name) meta.name = name;
      return this.strip(meta);
    });
  }

  async getMeta(id: string): Promise<RemoteFile> {
    return this.strip(await this.readMeta(id));
  }

  async download(id: string): Promise<Buffer> {
    await this.readMeta(id);
    return withRetry(() => fs.readFile(this.binPath(id)));
  }

  async rename(id: string, name: string): Promise<void> {
    await this.mutate(id, (meta) => {
      meta.name = name;
      meta.modifiedTime = Date.now();
    });
  }

  async move(id: string, newParentId: string, oldParentId: string): Promise<void> {
    await this.mutate(id, (meta) => {
      meta.parents = [...meta.parents.filter((p) => p !== oldParentId), newParentId];
    });
  }

  async trash(id: string): Promise<void> {
    await this.mutate(id, (meta) => {
      meta.trashed = true;
    });
  }

  async untrash(id: string): Promise<void> {
    await this.mutate(id, (meta) => {
      meta.trashed = false;
    });
  }

  async remove(id: string): Promise<void> {
    const key = `${this.dir}:${id}`;
    await (LocalStorage.locks.get(key) ?? Promise.resolve()).catch(() => undefined);
    await withRetry(() => fs.rm(this.metaPath(id), { force: true }));
    await withRetry(() => fs.rm(this.binPath(id), { force: true }));
    await withRetry(() => fs.rm(path.join(this.dir, `${safe(id)}.revs`), { recursive: true, force: true }));
  }

  async setAppProperties(id: string, props: AppProps): Promise<void> {
    await this.mutate(id, (meta) => {
      for (const [k, v] of Object.entries(props)) {
        if (v === null) delete meta.appProperties[k];
        else meta.appProperties[k] = v;
      }
    });
  }

  private async all(): Promise<Meta[]> {
    let names: string[] = [];
    try {
      names = await fs.readdir(this.dir);
    } catch {
      return [];
    }
    const out: Meta[] = [];
    for (const n of names.filter((n) => n.endsWith(".json"))) {
      try {
        out.push(JSON.parse(await fs.readFile(path.join(this.dir, n), "utf8")) as Meta);
      } catch {
        /* a file being written; skip */
      }
    }
    return out;
  }

  async listChildren(parentId: string): Promise<RemoteFile[]> {
    return (await this.all()).filter((m) => !m.trashed && m.parents.includes(parentId)).map((m) => this.strip(m));
  }

  async findByAppProperty(key: string, value: string, folder: boolean): Promise<RemoteFile[]> {
    return (await this.all())
      .filter((m) => !m.trashed && m.appProperties[key] === value && (m.mimeType === FOLDER_MIME) === folder)
      .map((m) => this.strip(m));
  }

  async listRevisions(id: string): Promise<RemoteRevision[]> {
    return (await this.readMeta(id)).revisions;
  }

  async downloadRevision(id: string, revisionId: string): Promise<Buffer> {
    const meta = await this.readMeta(id);
    if (!meta.revisions.some((r) => r.id === revisionId)) throw new HttpError(404, "revision_missing", "Esa versión ya no existe");
    return withRetry(() => fs.readFile(this.revPath(id, revisionId)));
  }

  async keepRevision(id: string, revisionId: string): Promise<void> {
    await this.mutate(id, (meta) => {
      const r = meta.revisions.find((x) => x.id === revisionId);
      if (r) r.keepForever = true;
    });
  }

  /** The local store doesn't index contents. */
  async searchContent(): Promise<null> {
    return null;
  }
}

function newId() {
  return crypto.randomBytes(12).toString("base64url");
}

function safe(id: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new HttpError(400, "bad_id", "Identificador inválido");
  return id;
}

function clean(props: AppProps): Record<string, string> {
  return Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null)) as Record<string, string>;
}

/**
 * Errors Windows gives for a file that another program has open for a moment (an antivirus
 * scanning a file just written, the search indexer, a backup tool). They clear by themselves, so the
 * operation is tried again a few times before it counts as failed.
 */
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);
const RETRY_DELAYS_MS = [15, 30, 60, 120, 250, 500, 1000];

async function withRetry<T>(op: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await op();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? "";
      if (!BUSY.has(code) || attempt >= RETRY_DELAYS_MS.length) throw e;
      await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/**
 * Writes a file whole or not at all: to a temporary file next to it, then renamed over it. On
 * Windows the rename can find the file busy (EPERM): it is retried, and if it still fails the
 * temporary file is removed instead of being left behind.
 */
async function writeAtomic(file: string, bytes: Buffer) {
  const tmp = `${file}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await withRetry(() => fs.writeFile(tmp, bytes));
  try {
    await withRetry(() => fs.rename(tmp, file));
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

const cleanedDirs = new Set<string>();

/** Temporary files left by an earlier failed write (older than ten minutes): removed once per start. */
function cleanStaleTemps(dir: string) {
  if (cleanedDirs.has(dir)) return;
  cleanedDirs.add(dir);
  void (async () => {
    const cutoff = Date.now() - 10 * 60_000;
    const names = await fs.readdir(dir).catch(() => [] as string[]);
    for (const name of names.filter((n) => n.endsWith(".tmp"))) {
      const p = path.join(dir, name);
      const st = await fs.stat(p).catch(() => null);
      if (st?.isFile() && st.mtimeMs < cutoff) await fs.rm(p, { force: true }).catch(() => undefined);
    }
  })();
}
