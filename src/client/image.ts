"use client";

import { LOCAL_IMAGE_MAX_BYTES, megabytes } from "@/shared/limits";

/**
 * Prepares an image picked from the computer: scaled down in the browser (longest side 1200 px by
 * default) and encoded as WebP (JPEG where WebP encoding isn't available), so storage keeps a light
 * image. GIFs are kept as they are, to keep animation.
 *
 * Covers that stay on this PC take any image or GIF (up to 25 MB). What is shown on the profile
 * (photo, banner, background) passes `maxBytes`: over it, it asks for a lighter one.
 */
const MAX_SIDE = 1200;

export async function prepareCover(file: File, maxSide = MAX_SIDE, opts: { maxBytes?: number; what?: string } = {}): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new Error("Elegí un archivo de imagen");
  if (file.size > LOCAL_IMAGE_MAX_BYTES) throw new Error(`La imagen supera los ${megabytes(LOCAL_IMAGE_MAX_BYTES)}`);
  const heavy = (bytes: number) =>
    new Error(`${opts.what ?? "La imagen"} pesa ${megabytes(bytes)} y lo que se muestra en tu perfil puede pesar hasta ${megabytes(opts.maxBytes ?? 0)}. Elegí una más liviana.`);
  if (file.type === "image/gif") {
    if (opts.maxBytes && file.size > opts.maxBytes) throw heavy(file.size);
    return file;
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("No se pudo leer la imagen");
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("El navegador no permite procesar imágenes");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.85));
  let out = await encode("image/webp");
  if (!out || out.type !== "image/webp") out = await encode("image/jpeg");
  if (!out) throw new Error("No se pudo convertir la imagen");
  if (opts.maxBytes && out.size > opts.maxBytes) throw heavy(out.size);
  return out;
}
