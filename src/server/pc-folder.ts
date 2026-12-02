import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config";
import { db, now } from "./db";
import { STORABLE, cleanName, splitName } from "./formats";
import { HttpError } from "./http";
import { isRealAccount, plainUser, type User } from "./session";
import { usernameOf } from "./social";
import { profileSetupDone } from "./profile";
import { createFolder, ensureWorkspace, moveDocument, renameDocument, replaceFromPc, uploadDocument } from "./workspace";

/**
 * «Miiseik documentos»: the documents of each account as ordinary files the person can see, open,
 * search and copy from Windows' File Explorer (decision of 2-dic): Documentos › Miiseik documentos ›
 * <account> › <folder> › <document>.docx. The desktop app tells the server where (MIISEIK_DOCUMENTOS).
 *
 * The app's own store (local-drive, with each document's history) stays the original; this folder
 * is kept up to date with it, both ways:
 * - Everything done in the app reaches the folder a moment later: new documents, every save,
 *   renaming, moving, new folders. Deleting in the app moves the file to the folder's `.papelera`.
 * - What is done in the folder reaches the app the next time it looks (opening a document, listing
 *   folders): a document edited with Word comes in as a new version (the app's history keeps the
 *   previous one); a file renamed or moved to another folder renames or moves the document; a file
 *   or a folder added there appears in the app. A file deleted there comes back (deleting is done
 *   in the app, which can undo it); if both sides changed, the folder's version is kept as a copy.
 */

const PAPELERA = ".papelera";
const NAME_MAX = 80;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const SCAN_EVERY_MS = 4000;

/** The base folder (Documentos › Miiseik documentos), or null outside the desktop app. */
export function pcRoot(): string | null {
  const dir = process.env.MIISEIK_DOCUMENTOS;
  return config.storageMode === "local" && dir && path.isAbsolute(dir) ? dir : null;
}

export function pcEnabled(user: Pick<User, "email">): boolean {
  return !!pcRoot() && isRealAccount(user);
}

// ---------- names that Windows accepts ----------

/** A file or folder name Windows accepts, from the app's name. */
export function safeName(raw: string, fallback = "Sin título"): string {
  let name = cleanName(raw)
    .replace(/[<>:"|?*]/g, "-")
    .replace(/[. ]+$/g, "")
    .replace(/^[. ]+/g, "");
  if (name.length > NAME_MAX) name = name.slice(0, NAME_MAX).replace(/[. ]+$/g, "");
  if (!name) name = fallback;
  if (RESERVED.test(name)) name = `${name}_`;
  return name;
}

/** `base`, or `base (2)`, `base (3)`… whichever isn't taken (case doesn't count, as in Windows). */
function unique(base: string, ext: string, taken: (candidate: string) => boolean): string {
  const dot = ext ? `.${ext}` : "";
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${base}${dot}` : `${base} (${n})${dot}`;
    if (!taken(candidate.toLowerCase())) return candidate;
  }
}

const ignored = (name: string) => name.startsWith(".") || name.startsWith("~$") || /\.(tmp|crdownload|part)$/i.test(name) || /^(desktop\.ini|thumbs\.db)$/i.test(name);

// ---------- what was written (pc_folders, pc_copies) ----------

interface CopyRow {
  doc_id: string;
  user_id: string;
  rel_path: string;
  version: number;
  mtime_ms: number;
  size: number;
  sha: string;
}

interface DocRow {
  id: string;
  user_id: string;
  folder_id: string;
  title: string;
  ext: string;
  remote_id: string;
  content_version: number;
  storage_choice: string;
  deleted_at: number | null;
}

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const copyOf = (docId: string) => db().prepare("SELECT * FROM pc_copies WHERE doc_id = ?").get(docId) as CopyRow | undefined;

function saveCopy(userId: string, docId: string, rel: string, version: number, st: { mtimeMs: number; size: number }, hash: string) {
  db()
    .prepare("INSERT OR REPLACE INTO pc_copies (doc_id, user_id, rel_path, version, mtime_ms, size, sha, written_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .run(docId, userId, rel, version, Math.round(st.mtimeMs), st.size, hash, now());
}

const changedOutside = (st: { mtimeMs: number; size: number }, c: CopyRow) => Math.round(st.mtimeMs) !== Math.round(c.mtime_ms) || st.size !== c.size;

async function statOrNull(p: string) {
  try {
    const st = await fs.stat(p);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** The account's folder (Miiseik documentos › <@usuario>), created the first time. */
export async function accountDir(user: User): Promise<string> {
  const root = pcRoot();
  if (!root) throw new HttpError(409, "no_pc_folder", "La carpeta de documentos es de la app de escritorio.");
  let name = (db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'pc.dir'").get(user.id) as { value: string } | undefined)?.value;
  if (!name) {
    const others = new Set(
      (db().prepare("SELECT value FROM preferences WHERE key = 'pc.dir' AND user_id != ?").all(user.id) as { value: string }[]).map((r) => r.value.toLowerCase()),
    );
    name = unique(safeName(usernameOf(user) || user.email.split("@")[0], "Mi cuenta"), "", (c) => others.has(c));
    db().prepare("INSERT OR REPLACE INTO preferences (user_id, key, value) VALUES (?, 'pc.dir', ?)").run(user.id, name);
  }
  const dir = path.join(root, name);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** The folder's name inside the account's folder (chosen once; renaming the folder renames it). */
function folderDirName(userId: string, folderId: string, folderName: string): string {
  const known = db().prepare("SELECT dir FROM pc_folders WHERE folder_id = ?").get(folderId) as { dir: string } | undefined;
  if (known) return known.dir;
  const taken = new Set((db().prepare("SELECT dir FROM pc_folders WHERE user_id = ?").all(userId) as { dir: string }[]).map((r) => r.dir.toLowerCase()));
  taken.add(PAPELERA);
  const dir = unique(safeName(folderName, "Carpeta"), "", (c) => taken.has(c));
  db().prepare("INSERT OR REPLACE INTO pc_folders (folder_id, user_id, dir) VALUES (?, ?, ?)").run(folderId, userId, dir);
  return dir;
}

// ---------- one thing at a time per account ----------

const queues = new Map<string, Promise<unknown>>();

function queued<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = queues.get(userId) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  queues.set(userId, tail);
  void tail.then(() => {
    if (queues.get(userId) === tail) queues.delete(userId);
  });
  return run;
}

function userOf(userId: string): User | null {
  const r = db().prepare("SELECT id, email, name, picture FROM users WHERE id = ?").get(userId) as User | undefined;
  return r ? plainUser(r) : null;
}

function warn(what: string, e: unknown) {
  console.warn(`[carpeta en la PC] ${what}:`, e instanceof Error ? e.message : e);
}

// ---------- from the app to the folder ----------

const timers = new Map<string, { timer: ReturnType<typeof setTimeout>; userId: string }>();
const attempts = new Map<string, number>();
const RETRY_MS = [5_000, 20_000, 60_000, 300_000];

function cancel(docId: string) {
  const t = timers.get(docId);
  if (t) clearTimeout(t.timer);
  timers.delete(docId);
}

function writeNow(userId: string, docId: string) {
  const user = userOf(userId);
  if (user && pcEnabled(user)) void queued(userId, () => writeCopy(user, docId)).catch((e) => retry(userId, docId, e));
}

/** Writes the document's copy soon (a burst of autosaves makes one write). */
export function pcCopySoon(userId: string, docId: string, delayMs = 1500) {
  if (!pcRoot()) return;
  cancel(docId);
  const timer = setTimeout(() => {
    timers.delete(docId);
    writeNow(userId, docId);
  }, delayMs);
  timer.unref?.();
  timers.set(docId, { timer, userId });
}

/** What is scheduled, done now, and waited for (tests; and before closing). */
export async function pcSettled(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const due = [...timers.entries()];
    for (const [docId, t] of due) {
      cancel(docId);
      writeNow(t.userId, docId);
    }
    await Promise.all([...queues.values()]);
    if (!timers.size) return;
  }
}

function retry(userId: string, docId: string, e: unknown) {
  warn(`no se pudo escribir ${docId}`, e);
  const n = attempts.get(docId) ?? 0;
  if (n >= RETRY_MS.length) return;
  attempts.set(docId, n + 1);
  pcCopySoon(userId, docId, RETRY_MS[n]);
}

function docRow(userId: string, docId: string): (DocRow & { folder_name: string }) | undefined {
  return db()
    .prepare("SELECT d.*, f.name AS folder_name FROM documents d JOIN folders f ON f.id = d.folder_id WHERE d.id = ? AND d.user_id = ? AND d.deleted_at IS NULL AND f.deleted_at IS NULL")
    .get(docId, userId) as (DocRow & { folder_name: string }) | undefined;
}

/** Writes in a temporary file next to it and then replaces: a half-written document is never seen. */
async function writeFileSafely(target: string, bytes: Buffer) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = path.join(path.dirname(target), `.~${crypto.randomBytes(6).toString("hex")}.tmp`);
  await fs.writeFile(tmp, bytes);
  try {
    await fs.rename(tmp, target);
  } catch (e) {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
    throw e;
  }
}

/**
 * The document's copy as it is in the app: written where its folder and title say (moved or renamed
 * from where it was), unless it is already there. A copy changed in the folder that the app didn't
 * see yet is kept first, as a new document next to it.
 */
async function writeCopy(user: User, docId: string): Promise<void> {
  const r = docRow(user.id, docId);
  if (!r || !r.remote_id) return;
  const acct = await accountDir(user);
  const dir = folderDirName(user.id, r.folder_id, r.folder_name);
  const rec = copyOf(docId);
  const wanted = `${safeName(r.title)}.${r.ext}`;
  // Keeps its current name (it may be «Título (2).docx») while the title and folder say the same.
  let rel: string;
  const recDir = rec ? path.dirname(rec.rel_path) : null;
  const recName = rec ? path.basename(rec.rel_path) : null;
  if (rec && recDir === dir && recName && recName.replace(/ \(\d+\)(?=\.[^.]+$)/, "").toLowerCase() === wanted.toLowerCase()) {
    rel = rec.rel_path;
  } else {
    const taken = new Set(
      (db().prepare("SELECT rel_path FROM pc_copies WHERE user_id = ? AND doc_id != ?").all(user.id, docId) as { rel_path: string }[])
        .filter((x) => path.dirname(x.rel_path) === dir)
        .map((x) => path.basename(x.rel_path).toLowerCase()),
    );
    const onDisk = new Set((await fs.readdir(path.join(acct, dir)).catch(() => [] as string[])).map((n) => n.toLowerCase()));
    if (recDir === dir && recName) onDisk.delete(recName.toLowerCase());
    rel = path.join(dir, unique(safeName(r.title), r.ext, (c) => taken.has(c) || onDisk.has(c)));
  }
  const target = path.join(acct, rel);
  const ws = await ensureWorkspace(user);
  const bytes = await ws.storage.download(r.remote_id);
  const hash = sha(bytes);

  if (rec) {
    const old = path.join(acct, rec.rel_path);
    const st = await statOrNull(old);
    if (st && changedOutside(st, rec)) {
      const outside = await fs.readFile(old);
      const h = sha(outside);
      if (h !== rec.sha && h !== hash) {
        // Changed in the folder and in the app: the folder's version stays, as its own document
        // (its file renamed to that document's name), and the app's is written as usual.
        const stamp = new Date().toLocaleString("es-AR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Argentina/Buenos_Aires" }).replace(/[/:]/g, "-");
        const kept = await uploadDocument(user, r.folder_id, `${r.title} (cambios en la PC ${stamp}).${r.ext}`, outside);
        const names = new Set((await fs.readdir(path.dirname(old))).map((n) => n.toLowerCase()));
        const keptPath = path.join(path.dirname(old), unique(safeName(kept.title), kept.ext, (c) => names.has(c)));
        await fs.rename(old, keptPath);
        await adoptAs(user, kept.id, keptPath, outside);
        db().prepare("DELETE FROM pc_copies WHERE doc_id = ?").run(docId);
        await writeFileSafely(target, bytes);
        saveCopy(user.id, docId, rel, r.content_version, await fs.stat(target), hash);
        attempts.delete(docId);
        return;
      }
    }
    if (st && old !== target) {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(old, target);
    }
  }
  const cur = await statOrNull(target);
  if (cur && rec && !changedOutside(cur, rec) && rec.sha === hash) {
    saveCopy(user.id, docId, rel, r.content_version, cur, hash);
  } else if (cur && sha(await fs.readFile(target)) === hash) {
    saveCopy(user.id, docId, rel, r.content_version, cur, hash);
  } else {
    await writeFileSafely(target, bytes);
    saveCopy(user.id, docId, rel, r.content_version, await fs.stat(target), hash);
  }
  attempts.delete(docId);
}

/** A file already in the folder is this document's copy (it came from there). */
async function adoptAs(user: User, docId: string, file: string, bytes: Buffer) {
  const acct = await accountDir(user);
  const d = db().prepare("SELECT content_version FROM documents WHERE id = ?").get(docId) as { content_version: number } | undefined;
  if (!d) return;
  cancel(docId);
  saveCopy(user.id, docId, path.relative(acct, file), d.content_version, await fs.stat(file), sha(bytes));
}

/** After a rename, a move or a delete in the app: the same in the folder. */
export function pcFollowDocument(user: User, docId: string, change: "rename" | "move" | "trash") {
  if (!pcEnabled(user)) return;
  if (change !== "trash") return pcCopySoon(user.id, docId, 200);
  cancel(docId);
  void queued(user.id, async () => {
    const rec = copyOf(docId);
    if (!rec) return;
    const acct = await accountDir(user);
    await toPapelera(acct, path.join(acct, rec.rel_path));
    db().prepare("DELETE FROM pc_copies WHERE doc_id = ?").run(docId);
  }).catch((e) => warn("mover a .papelera", e));
}

export function pcFollowFolder(user: User, folderId: string, change: "rename" | "trash") {
  if (!pcEnabled(user)) return;
  void queued(user.id, async () => {
    const known = db().prepare("SELECT dir FROM pc_folders WHERE folder_id = ?").get(folderId) as { dir: string } | undefined;
    if (!known) return;
    const acct = await accountDir(user);
    if (change === "trash") {
      await toPapelera(acct, path.join(acct, known.dir));
      db().prepare("DELETE FROM pc_copies WHERE user_id = ? AND doc_id IN (SELECT id FROM documents WHERE folder_id = ?)").run(user.id, folderId);
      db().prepare("DELETE FROM pc_folders WHERE folder_id = ?").run(folderId);
      return;
    }
    const f = db().prepare("SELECT name FROM folders WHERE id = ?").get(folderId) as { name: string } | undefined;
    if (!f || safeName(f.name, "Carpeta").toLowerCase() === known.dir.replace(/ \(\d+\)$/, "").toLowerCase()) return;
    const taken = new Set((db().prepare("SELECT dir FROM pc_folders WHERE user_id = ? AND folder_id != ?").all(user.id, folderId) as { dir: string }[]).map((r) => r.dir.toLowerCase()));
    taken.add(PAPELERA);
    const onDisk = new Set((await fs.readdir(acct).catch(() => [] as string[])).map((n) => n.toLowerCase()));
    onDisk.delete(known.dir.toLowerCase());
    const dir = unique(safeName(f.name, "Carpeta"), "", (c) => taken.has(c) || onDisk.has(c));
    if (await exists(path.join(acct, known.dir))) await fs.rename(path.join(acct, known.dir), path.join(acct, dir));
    else await fs.mkdir(path.join(acct, dir), { recursive: true });
    db().prepare("UPDATE pc_folders SET dir = ? WHERE folder_id = ?").run(dir, folderId);
    const rows = db().prepare("SELECT doc_id, rel_path FROM pc_copies WHERE user_id = ?").all(user.id) as { doc_id: string; rel_path: string }[];
    for (const r of rows) {
      if (path.dirname(r.rel_path) === known.dir) db().prepare("UPDATE pc_copies SET rel_path = ? WHERE doc_id = ?").run(path.join(dir, path.basename(r.rel_path)), r.doc_id);
    }
  }).catch((e) => warn(`carpeta (${change})`, e));
}

/** A new folder in the app: its folder in the PC right away (empty). */
export function pcFolderCreated(user: User, folderId: string) {
  if (!pcEnabled(user)) return;
  void queued(user.id, async () => {
    const f = db().prepare("SELECT name FROM folders WHERE id = ? AND user_id = ?").get(folderId, user.id) as { name: string } | undefined;
    if (!f) return;
    const acct = await accountDir(user);
    await fs.mkdir(path.join(acct, folderDirName(user.id, folderId, f.name)), { recursive: true });
  }).catch((e) => warn("carpeta nueva", e));
}

async function toPapelera(acct: string, p: string) {
  if (!(await exists(p))) return;
  const bin = path.join(acct, PAPELERA);
  await fs.mkdir(bin, { recursive: true });
  const { title, ext } = splitName(path.basename(p));
  const names = new Set((await fs.readdir(bin).catch(() => [] as string[])).map((n) => n.toLowerCase()));
  const isFile = !!(await statOrNull(p));
  const name = isFile ? unique(title, ext, (c) => names.has(c)) : unique(path.basename(p), "", (c) => names.has(c));
  await fs.rename(p, path.join(bin, name));
}

// ---------- from the folder to the app ----------

/**
 * Before the app opens a document: if its copy was edited in the folder (with Word, say), that
 * content comes in as a new version. The previous one stays in the document's history.
 */
export async function pcPickUp(user: User, docId: string): Promise<void> {
  if (!pcEnabled(user)) return;
  const rec = copyOf(docId);
  if (!rec || rec.user_id !== user.id) return;
  await queued(user.id, async () => {
    const acct = await accountDir(user);
    const file = path.join(acct, rec.rel_path);
    const st = await statOrNull(file);
    if (!st || !changedOutside(st, rec)) return;
    const bytes = await fs.readFile(file);
    const h = sha(bytes);
    if (h === rec.sha || bytes.length === 0) {
      if (bytes.length) saveCopy(user.id, docId, rec.rel_path, rec.version, st, h);
      return;
    }
    const doc = await replaceFromPc(user, docId, bytes);
    saveCopy(user.id, docId, rec.rel_path, doc.contentVersion, st, h);
  }).catch((e) => warn(`traer cambios de ${docId}`, e));
}

const lastScan = new Map<string, number>();
const started = new Set<string>();

/**
 * Once per start of the app and account: the folder made (or completed) with every folder and
 * document of the account. Copies that are missing or behind are written in the background.
 */
export function pcStart(user: User) {
  // After the first «armá tu perfil»: the folder takes the @usuario chosen there.
  if (!pcEnabled(user) || started.has(user.id) || !profileSetupDone(user)) return;
  started.add(user.id);
  void queued(user.id, async () => {
    const acct = await accountDir(user);
    const folders = db().prepare("SELECT id, name FROM folders WHERE user_id = ? AND deleted_at IS NULL").all(user.id) as { id: string; name: string }[];
    for (const f of folders) await fs.mkdir(path.join(acct, folderDirName(user.id, f.id, f.name)), { recursive: true });
    const docs = db()
      .prepare(
        `SELECT d.id, d.content_version, c.version, c.rel_path FROM documents d JOIN folders f ON f.id = d.folder_id LEFT JOIN pc_copies c ON c.doc_id = d.id
         WHERE d.user_id = ? AND d.deleted_at IS NULL AND f.deleted_at IS NULL AND d.remote_id != ''`,
      )
      .all(user.id) as { id: string; content_version: number; version: number | null; rel_path: string | null }[];
    let i = 0;
    for (const d of docs) {
      const missing = !d.rel_path || !(await exists(path.join(acct, d.rel_path)));
      if (missing || d.version !== d.content_version) pcCopySoon(user.id, d.id, 500 + i++ * 150);
    }
  }).catch((e) => {
    started.delete(user.id);
    warn("preparar la carpeta", e);
  });
}

/**
 * Looks at the account's folder for what changed there (listing folders and documents calls it, at
 * most every few seconds): files renamed or moved, files and folders added. A copy deleted there is
 * written again.
 */
export async function pcScan(user: User): Promise<void> {
  if (!pcEnabled(user) || !profileSetupDone(user)) return;
  const last = lastScan.get(user.id) ?? 0;
  if (Date.now() - last < SCAN_EVERY_MS) return;
  lastScan.set(user.id, Date.now());
  pcStart(user);
  await queued(user.id, () => scan(user)).catch((e) => warn("revisar la carpeta", e));
}

async function scan(user: User) {
  const acct = await accountDir(user);
  const entries = await fs.readdir(acct, { withFileTypes: true });
  const mapped = new Map(
    (db().prepare("SELECT p.folder_id, p.dir FROM pc_folders p JOIN folders f ON f.id = p.folder_id WHERE p.user_id = ? AND f.deleted_at IS NULL").all(user.id) as { folder_id: string; dir: string }[]).map(
      (r) => [r.dir.toLowerCase(), r.folder_id],
    ),
  );
  // Folders made in the PC: folders of the app.
  for (const e of entries) {
    if (!e.isDirectory() || ignored(e.name) || mapped.has(e.name.toLowerCase())) continue;
    const folder = await createFolder(user, e.name);
    db().prepare("INSERT OR REPLACE INTO pc_folders (folder_id, user_id, dir) VALUES (?, ?, ?)").run(folder.id, user.id, e.name);
    mapped.set(e.name.toLowerCase(), folder.id);
  }
  const copies = db()
    .prepare("SELECT c.* FROM pc_copies c JOIN documents d ON d.id = c.doc_id WHERE c.user_id = ? AND d.deleted_at IS NULL")
    .all(user.id) as unknown as CopyRow[];
  const byPath = new Map(copies.map((c) => [c.rel_path.toLowerCase(), c]));
  const found: { rel: string; dir: string; name: string; folderId: string }[] = [];
  for (const [dirLower, folderId] of mapped) {
    const dirName = (db().prepare("SELECT dir FROM pc_folders WHERE folder_id = ?").get(folderId) as { dir: string }).dir;
    const files = await fs.readdir(path.join(acct, dirName), { withFileTypes: true }).catch(() => []);
    for (const f of files) {
      if (!f.isFile() || ignored(f.name)) continue;
      const rel = path.join(dirName, f.name);
      if (byPath.has(rel.toLowerCase())) continue;
      if (!STORABLE.has(splitName(f.name).ext)) continue;
      found.push({ rel, dir: dirLower, name: f.name, folderId });
    }
  }
  const missing: CopyRow[] = [];
  for (const c of copies) if (!(await exists(path.join(acct, c.rel_path)))) missing.push(c);
  // Renamed or moved in the PC: the same content under another name or in another folder.
  const hashes = new Map<string, string>();
  const hashOf = async (rel: string) => {
    let h = hashes.get(rel);
    if (!h) {
      h = sha(await fs.readFile(path.join(acct, rel)));
      hashes.set(rel, h);
    }
    return h;
  };
  for (const c of missing) {
    let match: (typeof found)[number] | undefined;
    for (const f of found) {
      if (splitName(f.name).ext !== splitName(c.rel_path).ext) continue;
      if ((await hashOf(f.rel)) === c.sha) {
        match = f;
        break;
      }
    }
    if (!match) {
      pcCopySoon(user.id, c.doc_id, 300);
      continue;
    }
    found.splice(found.indexOf(match), 1);
    const st = await fs.stat(path.join(acct, match.rel));
    saveCopy(user.id, c.doc_id, match.rel, c.version, st, c.sha);
    const doc = db().prepare("SELECT folder_id, title FROM documents WHERE id = ?").get(c.doc_id) as { folder_id: string; title: string };
    if (doc.folder_id !== match.folderId) await moveDocument(user, c.doc_id, match.folderId);
    const title = splitName(cleanName(match.name)).title;
    if (title !== doc.title && title.replace(/ \(\d+\)$/, "") !== safeName(doc.title)) await renameDocument(user, c.doc_id, title);
  }
  // New files in the PC: documents of the app.
  for (const f of found) {
    const file = path.join(acct, f.rel);
    const bytes = await fs.readFile(file);
    if (!bytes.length) continue;
    const doc = await uploadDocument(user, f.folderId, cleanName(f.name), bytes);
    await adoptAs(user, doc.id, file, bytes);
  }
}

/** Where the account's folder is, for Ajustes; null outside the desktop app. */
export function pcFolderPath(user: User): string | null {
  const root = pcRoot();
  if (!root || !isRealAccount(user)) return null;
  const name = (db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'pc.dir'").get(user.id) as { value: string } | undefined)?.value;
  return name ? path.join(root, name) : root;
}

/** Opens the account's folder in Windows' File Explorer. */
export async function openPcFolder(user: User): Promise<void> {
  if (!pcEnabled(user)) throw new HttpError(409, "no_pc_folder", "La carpeta de documentos es de la app de escritorio.");
  const dir = await accountDir(user);
  if (process.platform !== "win32") throw new HttpError(409, "not_windows", `La carpeta está en ${dir}`);
  spawn("explorer.exe", [dir], { detached: true, stdio: "ignore" }).unref();
}
