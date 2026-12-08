"use client";

import { PROFILE_FILE_MAX_BYTES, PROFILE_VIDEO_MAX_SECONDS, isProfileVideo, megabytes } from "@/shared/limits";

/** What a file chosen for the banner or the background is: image or video, and its size in pixels. */
export interface LookFileInfo {
  video: boolean;
  width: number;
  height: number;
}

/**
 * Windows sometimes gives a video an empty or odd type (video/x-m4v, application/octet-stream): the
 * extension is what tells MP4 and WebM apart, so the file gets the right type before it is checked.
 */
export function withVideoType(file: File): File {
  if (isProfileVideo(file.type) || file.type.startsWith("image/")) return file;
  const ext = file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const type = ext === "mp4" || ext === "m4v" ? "video/mp4" : ext === "webm" ? "video/webm" : null;
  return type ? new File([file], file.name, { type, lastModified: file.lastModified }) : file;
}

/**
 * Looks at a file chosen for the banner or the background before sending it: a video has to be MP4
 * or WebM, weigh up to 5 MB, last up to 20 seconds and be playable here. Throws a message otherwise.
 */
export async function inspectLookFile(file: File): Promise<LookFileInfo> {
  if (file.type.startsWith("video/")) {
    if (!isProfileVideo(file.type)) throw new Error("Los videos tienen que ser MP4 o WebM");
    if (file.size > PROFILE_FILE_MAX_BYTES) {
      throw new Error(`El video pesa ${megabytes(file.size)} y lo que se muestra en tu perfil puede pesar hasta ${megabytes(PROFILE_FILE_MAX_BYTES)}. Probá con uno más corto o comprimilo (por ejemplo con HandBrake).`);
    }
    const url = URL.createObjectURL(file);
    try {
      const video = document.createElement("video");
      video.preload = "metadata";
      video.muted = true;
      video.src = url;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("No se pudo leer ese video (tardó demasiado). Probá con otro MP4 (H.264) o WebM.")), 15_000);
        video.addEventListener("loadedmetadata", () => (clearTimeout(timer), resolve()), { once: true });
        video.addEventListener("error", () => (clearTimeout(timer), reject(new Error(unreadable(video.error)))), { once: true });
      });
      const seconds = await lengthOf(video);
      if (!(seconds <= PROFILE_VIDEO_MAX_SECONDS)) {
        throw new Error(`El video dura ${Number.isFinite(seconds) ? `${Math.round(seconds)} segundos` : "demasiado"} y puede durar hasta ${PROFILE_VIDEO_MAX_SECONDS}. Cortalo a una parte más corta.`);
      }
      return { video: true, width: video.videoWidth, height: video.videoHeight };
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  if (!file.type.startsWith("image/")) throw new Error("Elegí una imagen o un video (MP4 o WebM)");
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("No se pudo leer la imagen");
  const info = { video: false, width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return info;
}

/** Why a chosen video can't be played here, in words. */
function unreadable(error: MediaError | null): string {
  if (error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED || error?.code === MediaError.MEDIA_ERR_DECODE) {
    return "No se pudo leer ese video: su formato interno no se puede reproducir (pasa con los HEVC/H.265 de muchos celulares). Convertilo a MP4 (H.264) o WebM, por ejemplo con HandBrake.";
  }
  return "No se pudo leer ese video. Usá un MP4 (H.264) o un WebM.";
}

/**
 * The length of a video in seconds. Some WebM files (screen recorders, browsers) don't say it in
 * their header: the browser finds it by going to the end.
 */
async function lengthOf(video: HTMLVideoElement): Promise<number> {
  if (Number.isFinite(video.duration)) return video.duration;
  await new Promise<void>((resolve) => {
    const done = () => (clearTimeout(timer), resolve());
    const timer = setTimeout(done, 5_000);
    video.addEventListener("durationchange", () => Number.isFinite(video.duration) && done());
    video.addEventListener("seeked", done, { once: true });
    video.currentTime = Number.MAX_SAFE_INTEGER;
  });
  return video.duration;
}
