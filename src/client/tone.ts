"use client";

import { useEffect, useState } from "react";

/**
 * Whether a background the person chose (an image and/or a color) is dark or light, so the text over
 * it can be light or dark and always read well: "dark" means light text goes on top.
 */
export type Tone = "dark" | "light";

/** Relative luminance (WCAG) of a channel 0–255. */
function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** A color #rrggbb: the text color (white or near black) with the higher contrast. */
export function toneOfColor(hex: string): Tone {
  const n = Number.parseInt(hex.slice(1), 16);
  const l = luminance((n >> 16) & 255, (n >> 8) & 255, n & 255);
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.05 ? "dark" : "light";
}

// Measured once per image address (the address changes with every new image).
const measured = new Map<string, Tone>();

/** A frame from the middle of a video, once it can be drawn. */
async function videoFrame(url: string): Promise<HTMLVideoElement> {
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  video.src = url;
  const when = (event: string) => new Promise<void>((resolve, reject) => {
    video.addEventListener(event, () => resolve(), { once: true });
    video.addEventListener("error", () => reject(new Error("No se pudo leer el video")), { once: true });
  });
  await when("loadedmetadata");
  if (Number.isFinite(video.duration) && video.duration > 0) {
    const seeked = when("seeked");
    video.currentTime = video.duration / 2;
    await seeked;
  } else {
    await when("loadeddata");
  }
  return video;
}

/** An image (or the middle frame of a video): its average luminance, from a small copy drawn in the browser. */
async function toneOfImage(url: string, video = false): Promise<Tone> {
  const known = measured.get(url);
  if (known) return known;
  let img: CanvasImageSource;
  if (video) {
    img = await videoFrame(url);
  } else {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    img = picture;
  }
  const size = 24;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return "dark";
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 16) continue;
    sum += luminance(data[i], data[i + 1], data[i + 2]);
    count++;
  }
  // Only clearly bright images get dark text: in between, light text (with its shadow) reads better.
  const tone: Tone = count && sum / count > 0.3 ? "light" : "dark";
  measured.set(url, tone);
  return tone;
}

/**
 * The tone of an image and/or a color; null when there is neither (the theme's own look, nothing to
 * adapt). While the image is measured, the color's tone (or "dark").
 */
export function useTone(url: string | null, color: string | null, video = false): Tone | null {
  const [image, setImage] = useState<{ url: string; tone: Tone } | null>(() => {
    const t = url ? measured.get(url) : undefined;
    return url && t ? { url, tone: t } : null;
  });
  useEffect(() => {
    if (!url) return;
    let alive = true;
    toneOfImage(url, video).then(
      (tone) => alive && setImage({ url, tone }),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [url, video]);
  if (url) return image?.url === url ? image.tone : color ? toneOfColor(color) : "dark";
  return color ? toneOfColor(color) : null;
}
