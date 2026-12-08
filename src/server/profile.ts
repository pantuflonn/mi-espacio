import { HttpError, badRequest } from "./http";
import type { User } from "./session";
import { usernameOf } from "./social";
import { ensureWorkspace, getPreference, setPreference } from "./workspace";
import { db } from "./db";
import type { ProfileDTO, ThemePref } from "@/shared/types";
import { PROFILE_FILE_MAX_BYTES, isProfileVideo, looksLikeVideo, megabytes } from "@/shared/limits";

/**
 * The user's profile: display name, photo, banner, background and theme. Stored as preferences; the
 * photo, the banner and the background themselves are kept with the covers in storage (Drive, this
 * PC in local mode, or the server's copies for someone who keeps their documents on their computer).
 *
 * The name and the photo are the person's own, chosen in Mi espacio: the Google account's are never
 * shown (signing in only says who you are). Without a photo of their own, there is no photo.
 */

const IMAGE_TYPES = new Set(["image/webp", "image/jpeg", "image/png", "image/gif", "image/avif"]);

/** The photo, the banner and the background are seen from every PC: each can weigh up to 5 MB. */
function tooHeavy(what: string, bytes: number): HttpError {
  return new HttpError(
    413,
    "too_heavy",
    `${what} pesa ${megabytes(bytes)} y lo que se muestra en tu perfil puede pesar hasta ${megabytes(PROFILE_FILE_MAX_BYTES)}. Elegí una más liviana.`,
  );
}
const COLOR = /^#[0-9a-f]{6}$/i;

export function profileOf(user: User): ProfileDTO {
  const name = getPreference(user, "profile.name");
  const own = getPreference(user, "avatar.remote_id");
  const version = getPreference(user, "avatar.updated") ?? "0";
  return {
    // Until the person chooses a name, their @username (never the Google account's name).
    displayName: name || usernameOf(user),
    avatarUrl: own ? `/api/profile/avatar?v=${version}` : null,
    hasOwnAvatar: !!own,
  };
}

/** Whether the person already chose their name (the first time they enter, the app asks for it). */
export function profileSetupDone(user: User): boolean {
  return getPreference(user, "profile.setup") === "1";
}

export function markProfileSetup(user: User) {
  setPreference(user, "profile.setup", "1");
}

export function setDisplayName(user: User, raw: unknown): ProfileDTO {
  if (typeof raw !== "string") throw badRequest("Falta el nombre");
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!name) throw badRequest("El nombre no puede estar vacío");
  setPreference(user, "profile.name", name);
  return profileOf(user);
}

export function themeOf(user: User): ThemePref {
  // Until the person chooses, the app follows Windows (most people use it dark).
  const t = getPreference(user, "ui.theme");
  return t === "dark" || t === "light" ? t : "system";
}

export function setTheme(user: User, raw: unknown): ThemePref {
  if (raw !== "light" && raw !== "dark" && raw !== "system") throw badRequest("Tema inválido");
  setPreference(user, "ui.theme", raw);
  return raw;
}

/** Ajustes › Apariencia › Barra lateral: "auto" hides it at the left edge until the mouse gets there. */
export function sidebarAutoHideOf(user: User): boolean {
  return getPreference(user, "ui.sidebar") === "auto";
}

export function setSidebarAutoHide(user: User, raw: unknown): boolean {
  if (typeof raw !== "boolean") throw badRequest("Valor inválido para la barra lateral");
  setPreference(user, "ui.sidebar", raw ? "auto" : "fixed");
  return raw;
}

/** Ajustes › Apariencia › «Barra superior transparente en el perfil»: on the profile pages the background covers the top bar too. */
export function profileTopbarClearOf(user: User): boolean {
  return getPreference(user, "ui.topbarClear") === "on";
}

export function setProfileTopbarClear(user: User, raw: unknown): boolean {
  if (typeof raw !== "boolean") throw badRequest("Valor inválido para la barra superior");
  setPreference(user, "ui.topbarClear", raw ? "on" : "off");
  return raw;
}

/**
 * Ajustes › Apariencia › «Videos de los perfiles en movimiento». They move unless the person turns
 * it off here: Windows' «Mostrar animaciones» is off on many PCs for speed, not by choice, so the
 * app doesn't follow it for a video someone chose on purpose.
 */
export function profileVideosStillOf(user: User): boolean {
  return getPreference(user, "ui.lookVideos") === "still";
}

export function setProfileVideosStill(user: User, raw: unknown): boolean {
  if (typeof raw !== "boolean") throw badRequest("Valor inválido para los videos del perfil");
  setPreference(user, "ui.lookVideos", raw ? "still" : "play");
  return raw;
}

/** Keeps an image of the profile (photo or banner) in the account's storage, replacing the earlier one. */
async function storeImage(user: User, key: "avatar" | LookPart, fileBase: string, bytes: Buffer, mime: string) {
  const ws = await ensureWorkspace(user);
  const ext = mime.split("/")[1];
  let id = getPreference(user, `${key}.remote_id`);
  if (id) {
    try {
      await ws.storage.updateContent(id, bytes, mime, `${fileBase}.${ext}`);
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 404)) throw e;
      id = null;
    }
  }
  if (!id) id = (await ws.storage.createFile(`${fileBase}.${ext}`, mime, bytes, ws.coversId, { wsRole: key })).id;
  setPreference(user, `${key}.remote_id`, id);
  setPreference(user, `${key}.mime`, mime);
  setPreference(user, `${key}.updated`, String(Date.now()));
}

async function dropImage(user: User, key: "avatar" | LookPart) {
  const id = getPreference(user, `${key}.remote_id`);
  if (!id) return;
  const ws = await ensureWorkspace(user);
  await ws.storage.trash(id).catch(() => undefined);
  db().prepare("DELETE FROM preferences WHERE user_id = ? AND key IN (?, ?, ?)").run(user.id, `${key}.remote_id`, `${key}.mime`, `${key}.updated`);
}

async function imageContent(user: User, key: "avatar" | LookPart, missing: string): Promise<{ bytes: Buffer; mime: string }> {
  const id = getPreference(user, `${key}.remote_id`);
  const mime = getPreference(user, `${key}.mime`);
  if (!id || !mime) throw new HttpError(404, "not_found", missing);
  const ws = await ensureWorkspace(user);
  return { bytes: await ws.storage.download(id), mime };
}

export async function setAvatar(user: User, bytes: Buffer, mime: string): Promise<ProfileDTO> {
  if (!IMAGE_TYPES.has(mime)) throw badRequest("La foto tiene que ser una imagen (WebP, JPEG, PNG, GIF o AVIF)");
  if (bytes.length > PROFILE_FILE_MAX_BYTES) throw tooHeavy("La foto", bytes.length);
  await storeImage(user, "avatar", "perfil", bytes, mime);
  return profileOf(user);
}

export async function removeAvatar(user: User): Promise<ProfileDTO> {
  await dropImage(user, "avatar");
  return profileOf(user);
}

export function avatarContent(user: User) {
  return imageContent(user, "avatar", "Sin foto de perfil");
}

// ---------- the profile's look: the banner (the whole card) and the background around it ----------

/** The two parts of a profile's look. Each is an image and/or a color, seen by everyone who sees the profile. */
export type LookPart = "banner" | "background";

const LOOK: Record<LookPart, { file: string; of: string; label: string; missing: string }> = {
  banner: { file: "banner", of: "del banner", label: "El banner", missing: "Sin banner" },
  background: { file: "fondo", of: "del fondo", label: "El fondo", missing: "Sin fondo" },
};

function lookOf(user: User, part: LookPart): { url: string | null; color: string | null; video: boolean } {
  const own = getPreference(user, `${part}.remote_id`);
  const color = getPreference(user, `${part}.color`);
  return {
    url: own ? `/api/people/${user.id}/${part}?v=${getPreference(user, `${part}.updated`) ?? "0"}` : null,
    color: color && COLOR.test(color) ? color.toLowerCase() : null,
    video: !!own && isProfileVideo(getPreference(user, `${part}.mime`)),
  };
}

async function setLookImage(user: User, part: LookPart, bytes: Buffer, mime: string) {
  const video = isProfileVideo(mime);
  if (!IMAGE_TYPES.has(mime) && !video) throw badRequest(`${LOOK[part].label} tiene que ser una imagen (WebP, JPEG, PNG, GIF o AVIF) o un video (MP4 o WebM)`);
  if (video && !looksLikeVideo(bytes, mime)) throw badRequest("Ese archivo no parece un video MP4 o WebM válido");
  if (bytes.length > PROFILE_FILE_MAX_BYTES) throw tooHeavy(`${video ? "El video" : "La imagen"} ${LOOK[part].of}`, bytes.length);
  await storeImage(user, part, LOOK[part].file, bytes, mime);
}

/** `#rrggbb`, or null (or "") for the app's own. */
function setLookColor(user: User, part: LookPart, raw: unknown) {
  if (raw === null || raw === "") {
    db().prepare("DELETE FROM preferences WHERE user_id = ? AND key = ?").run(user.id, `${part}.color`);
    return;
  }
  if (typeof raw !== "string" || !COLOR.test(raw)) throw badRequest("Color inválido (usá el formato #rrggbb)");
  setPreference(user, `${part}.color`, raw.toLowerCase());
}

// The banner covers the whole profile card (behind the photo, the name and the rest).

export interface Banner {
  /** The image, if the person chose one (the people route serves it to everyone who sees the profile). */
  bannerUrl: string | null;
  /** The color behind it, or the whole banner without an image (#rrggbb); null: the app's own. */
  bannerColor: string | null;
  /** The banner is a video (MP4 or WebM), not an image. */
  bannerVideo: boolean;
}

export function bannerOf(user: User): Banner {
  const l = lookOf(user, "banner");
  return { bannerUrl: l.url, bannerColor: l.color, bannerVideo: l.video };
}

export async function setBanner(user: User, bytes: Buffer, mime: string): Promise<Banner> {
  await setLookImage(user, "banner", bytes, mime);
  return bannerOf(user);
}

export async function removeBannerImage(user: User): Promise<Banner> {
  await dropImage(user, "banner");
  return bannerOf(user);
}

/** `#rrggbb`, or null for the app's own. */
export function setBannerColor(user: User, raw: unknown): Banner {
  setLookColor(user, "banner", raw);
  return bannerOf(user);
}

export function bannerContent(user: User) {
  return imageContent(user, "banner", LOOK.banner.missing);
}

// The background: the space around the card on the profile page (nothing else changes).

export interface Background {
  backgroundUrl: string | null;
  /** #rrggbb; null: the app's own (the theme's). */
  backgroundColor: string | null;
  /** The background is a video (MP4 or WebM), not an image. */
  backgroundVideo: boolean;
}

export function backgroundOf(user: User): Background {
  const l = lookOf(user, "background");
  return { backgroundUrl: l.url, backgroundColor: l.color, backgroundVideo: l.video };
}

export async function setBackground(user: User, bytes: Buffer, mime: string): Promise<Background> {
  await setLookImage(user, "background", bytes, mime);
  return backgroundOf(user);
}

export async function removeBackgroundImage(user: User): Promise<Background> {
  await dropImage(user, "background");
  return backgroundOf(user);
}

export function setBackgroundColor(user: User, raw: unknown): Background {
  setLookColor(user, "background", raw);
  return backgroundOf(user);
}

export function backgroundContent(user: User) {
  return imageContent(user, "background", LOOK.background.missing);
}
