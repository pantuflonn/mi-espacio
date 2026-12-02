/**
 * What is shown on the profile (photo, banner, background, and the covers of Favoritos and of the
 * folders shown there) goes to the cloud, where everyone who opens the profile downloads it: each
 * file can weigh up to 5 MB. On the PC itself, covers can be any image or GIF (up to 25 MB).
 */
export const PROFILE_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const LOCAL_IMAGE_MAX_BYTES = 25 * 1024 * 1024;

/** «2,8 MB», for messages. */
export function megabytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(1).replace(".", ",")} MB`;
}
