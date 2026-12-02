import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config";
import { HttpError, badRequest, notFound } from "../http";
import type { User } from "../session";
import { PROFILE_FILE_MAX_BYTES, isProfileVideo, megabytes } from "@/shared/limits";
import { OFFLINE } from "./request";
import { cloudSession } from "./session";

/**
 * The files of the profile in the cloud (photo, banner, background): Cloudflare R2 behind the
 * «miiseik-archivos» Worker (worker/src/index.js). Uploading and deleting go with the person's
 * Supabase token (only the owner); reading asks the database whether the viewer sees that profile.
 *
 * Bandwidth: a file's name carries its content's hash, so a new image is a new name; each PC keeps
 * what it downloaded in DATA_DIR/cache/nube and never downloads the same version twice.
 */

export type ProfilePart = "avatar" | "banner" | "background";

const EXT: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/avif": "avif", "video/mp4": "mp4", "video/webm": "webm" };
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
const FILE = /^(avatar|banner|background)-([0-9a-f]{16,64})\.(webp|jpg|png|gif|avif|mp4|webm)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const NAMES: Record<ProfilePart, string> = { avatar: "La foto", banner: "La imagen del banner", background: "La imagen del fondo" };

export function filesUrl(): string {
  return (process.env.MIISEIK_FILES_URL || "https://miiseik-archivos.pachfrancisco3.workers.dev").replace(/\/+$/, "");
}

/** «La imagen del banner pesa 7,2 MB…», when something meant for the profile is over the limit. */
export function tooHeavy(what: string, bytes: number): HttpError {
  return new HttpError(
    413,
    "too_heavy",
    `${what} pesa ${megabytes(bytes)} y lo que se muestra en tu perfil puede pesar hasta ${megabytes(PROFILE_FILE_MAX_BYTES)}. Elegí una más liviana.`,
  );
}

export function checkProfileImage(part: ProfilePart, bytes: Buffer) {
  if (bytes.length > PROFILE_FILE_MAX_BYTES) throw tooHeavy(NAMES[part], bytes.length);
}

/** The file's name inside the owner's folder (the key is `<uid>/perfil/<name>`). */
export function fileName(key: string | null | undefined): string | null {
  const name = key?.split("/").pop() ?? "";
  return FILE.test(name) ? name : null;
}

async function request(key: string, init: RequestInit & { timeoutMs?: number }): Promise<Response> {
  const { timeoutMs, ...rest } = init;
  const res = await fetch(`${filesUrl()}/f/${key}`, { ...rest, signal: AbortSignal.timeout(timeoutMs ?? 60_000) }).catch(() => null);
  if (!res) throw new HttpError(503, "files_unreachable", OFFLINE);
  return res;
}

async function failure(res: Response): Promise<HttpError> {
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401) return new HttpError(401, "cloud_reauth", "La sesión de tu cuenta venció. Volvé a entrar con Google desde Ajustes › Cuenta.");
  if (res.status === 413) return new HttpError(413, "too_heavy", `Lo que se muestra en tu perfil puede pesar hasta ${megabytes(PROFILE_FILE_MAX_BYTES)}.`);
  if (res.status === 404) return notFound("Ya no está disponible");
  return new HttpError(res.status >= 500 ? 503 : 400, "files_error", data.error ? `Los archivos de lo social respondieron: ${data.error}` : `Los archivos de lo social respondieron ${res.status}.`);
}

/** Uploads an image of the person's profile; returns its key (the earlier version of that part is removed there). */
export async function uploadProfileImage(user: User, part: ProfilePart, bytes: Buffer, mime: string): Promise<string> {
  const ext = EXT[mime];
  if (!ext || (part === "avatar" && isProfileVideo(mime))) throw badRequest("La imagen tiene que ser WebP, JPEG, PNG, GIF o AVIF");
  checkProfileImage(part, bytes);
  const { token, uid } = await cloudSession(user);
  const hash = crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  const key = `${uid}/perfil/${part}-${hash}.${ext}`;
  const res = await request(key, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": mime }, body: new Uint8Array(bytes), timeoutMs: 120_000 });
  if (!res.ok) throw await failure(res);
  return key;
}

/** Uploads a file of what the person shows (a document's copy or a cover) under the given key. */
export async function uploadCloudFile(user: User, key: string, bytes: Buffer, mime: string): Promise<void> {
  const { token, uid } = await cloudSession(user);
  if (!key.startsWith(`${uid}/`)) throw badRequest("Solo se suben archivos propios");
  const res = await request(key, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": mime }, body: new Uint8Array(bytes), timeoutMs: 180_000 });
  if (!res.ok) throw await failure(res);
}

/** `<hash>.<ext>` named after the content (the first 32 hex of its SHA-256). */
export function contentName(bytes: Buffer, ext: string): string {
  return `${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32)}.${ext}`;
}

export function imageExt(mime: string): string | null {
  return EXT[mime] ?? null;
}

const SHOWN_FILE = /^(?:[df]-)?[A-Za-z0-9_-]{6,40}-[0-9a-f]{16,64}\.[a-z]{2,4}$/;

/**
 * A file of what someone shows (a document of Favoritos or of a shown folder, or a cover), from
 * this PC's copy if it was downloaded before; otherwise from the cloud (which checks that the
 * viewer sees it), kept for next time. Its name changes with its content, so a copy is never old.
 */
export async function cloudShownFile(user: User, key: string, maxBytes: number): Promise<Buffer> {
  const [owner, folder, file] = key.split("/");
  if (!UUID.test(owner ?? "") || (folder !== "docs" && folder !== "portadas") || !SHOWN_FILE.test(file ?? "")) throw notFound("No disponible");
  const dir = path.join(config.dataDir, "cache", "nube", owner, folder);
  const cached = path.join(dir, file);
  try {
    const hit = await fs.readFile(cached);
    touch(cached);
    return hit;
  } catch {
    /* not downloaded yet */
  }
  const { token } = await cloudSession(user);
  const res = await request(key, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 120_000 });
  if (!res.ok) throw await failure(res);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > maxBytes) throw notFound("No disponible");
  // The earlier versions of the same document or cover go (same id, another hash).
  const sameItem = file.replace(/-[0-9a-f]{16,64}\.[a-z]{2,4}$/, "-");
  await fs.mkdir(dir, { recursive: true });
  for (const old of await fs.readdir(dir).catch(() => [] as string[])) {
    if (old.startsWith(sameItem) && old !== file) await fs.rm(path.join(dir, old), { force: true }).catch(() => undefined);
  }
  await fs.writeFile(cached, bytes).catch(() => undefined);
  void trimCloudCache();
  return bytes;
}

export async function deleteCloudFile(user: User, key: string): Promise<void> {
  const { token } = await cloudSession(user);
  const res = await request(key, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok && res.status !== 404) throw await failure(res);
}

/**
 * Someone's profile image, from this PC's copy if it was downloaded before; otherwise from the
 * cloud (which checks that the viewer sees that profile), kept for next time. The earlier versions
 * of that person's part are dropped from the copy.
 */
export async function cloudProfileImage(user: User, owner: string, part: ProfilePart, file: string): Promise<{ bytes: Buffer; mime: string }> {
  const m = FILE.exec(file);
  if (!UUID.test(owner) || !m || m[1] !== part || (part === "avatar" && (m[3] === "mp4" || m[3] === "webm"))) throw notFound("Sin imagen");
  const mime = MIME[m[3]];
  const dir = path.join(config.dataDir, "cache", "nube", owner);
  const cached = path.join(dir, file);
  try {
    const hit = await fs.readFile(cached);
    touch(cached);
    return { bytes: hit, mime };
  } catch {
    /* not downloaded yet */
  }
  const { token } = await cloudSession(user);
  const res = await request(`${owner}/perfil/${file}`, { headers: { Authorization: `Bearer ${token}` }, timeoutMs: 120_000 });
  if (!res.ok) throw await failure(res);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > PROFILE_FILE_MAX_BYTES) throw notFound("Sin imagen");
  await fs.mkdir(dir, { recursive: true });
  for (const old of await fs.readdir(dir).catch(() => [] as string[])) {
    if (old.startsWith(`${part}-`) && old !== file) await fs.rm(path.join(dir, old), { force: true }).catch(() => undefined);
  }
  await fs.writeFile(cached, bytes).catch(() => undefined);
  void trimCloudCache();
  return { bytes, mime };
}

// ---------- the copies of what other people show: this PC keeps only so much ----------

/** What the copies of other people's files (photos, banners, backgrounds, documents, covers) may take on this PC. */
export const CLOUD_CACHE_MAX_BYTES = 300 * 1024 * 1024;
let trimmedAt = 0;

/** Marks a copy as used now, so the oldest ones are the first to go. */
function touch(file: string) {
  const now = new Date();
  void fs.utimes(file, now, now).catch(() => undefined);
}

async function cachedFiles(dir: string): Promise<{ file: string; size: number; used: number }[]> {
  const out: { file: string; size: number; used: number }[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await cachedFiles(full)));
    else if (entry.isFile()) {
      const st = await fs.stat(full).catch(() => null);
      if (st) out.push({ file: full, size: st.size, used: st.mtimeMs });
    }
  }
  return out;
}

/**
 * When the copies pass `max`, the least recently used go until they take 80 % of it (they come
 * back from the cloud if they are needed again). At most once every ten minutes, unless `force`.
 * Returns how many files it removed.
 */
export async function trimCloudCache(max = CLOUD_CACHE_MAX_BYTES, opts: { dir?: string; force?: boolean } = {}): Promise<number> {
  const now = Date.now();
  if (!opts.force && now - trimmedAt < 10 * 60 * 1000) return 0;
  trimmedAt = now;
  const files = await cachedFiles(opts.dir ?? path.join(config.dataDir, "cache", "nube"));
  let total = files.reduce((n, f) => n + f.size, 0);
  if (total <= max) return 0;
  let removed = 0;
  for (const f of files.sort((a, b) => a.used - b.used)) {
    if (total <= max * 0.8) break;
    await fs.rm(f.file, { force: true }).catch(() => undefined);
    total -= f.size;
    removed++;
  }
  return removed;
}
