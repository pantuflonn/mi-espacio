/**
 * What is shown on the profile (photo, banner, background, and the covers of Favoritos and of the
 * folders shown there) goes to the cloud, where everyone who opens the profile downloads it: each
 * file can weigh up to 5 MB. On the PC itself, covers can be any image or GIF (up to 25 MB).
 */
export const PROFILE_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

/**
 * The banner and the background can also be a short video (MP4 or WebM): it plays on a loop with no
 * sound, weighs up to 5 MB like everything else on the profile, and lasts up to 20 seconds. The
 * photo is always an image.
 */
export const PROFILE_VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export const PROFILE_VIDEO_MAX_SECONDS = 20;

export function isProfileVideo(mime: string | null | undefined): boolean {
  return mime === "video/mp4" || mime === "video/webm";
}

/** Whether the bytes start like an MP4 («ftyp» box) or a WebM (EBML header), as `mime` says. */
export function looksLikeVideo(bytes: Uint8Array, mime: string): boolean {
  if (bytes.length < 12) return false;
  if (mime === "video/mp4") return String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]) === "ftyp";
  if (mime === "video/webm") return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
  return false;
}

/** «2,8 MB», for messages. */
export function megabytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1).replace(".", ",")} MB`;
}
