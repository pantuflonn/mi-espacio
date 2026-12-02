import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config";
import { HttpError, badRequest, notFound } from "../http";
import type { User } from "../session";
import { PROFILE_FILE_MAX_BYTES, megabytes } from "@/shared/limits";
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

const EXT: Record<string, string> = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/avif": "avif" };
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
const FILE = /^(avatar|banner|background)-([0-9a-f]{16,64})\.(webp|jpg|png|gif|avif)$/;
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
  if (!ext) throw badRequest("La imagen tiene que ser WebP, JPEG, PNG, GIF o AVIF");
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
    return await fs.readFile(cached);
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
  if (!UUID.test(owner) || !m || m[1] !== part) throw notFound("Sin imagen");
  const mime = MIME[m[3]];
  const dir = path.join(config.dataDir, "cache", "nube", owner);
  const cached = path.join(dir, file);
  try {
    return { bytes: await fs.readFile(cached), mime };
  } catch {
    /* not downloaded yet */
  }
  const { token } = await cloudSession(user);
  const res = await request(`${owner}/perfil/${file}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw await failure(res);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > PROFILE_FILE_MAX_BYTES) throw notFound("Sin imagen");
  await fs.mkdir(dir, { recursive: true });
  for (const old of await fs.readdir(dir).catch(() => [] as string[])) {
    if (old.startsWith(`${part}-`) && old !== file) await fs.rm(path.join(dir, old), { force: true }).catch(() => undefined);
  }
  await fs.writeFile(cached, bytes).catch(() => undefined);
  return { bytes, mime };
}
