"use client";

/**
 * Prepares a cover picked from the computer: scaled down in the browser (longest side 1200 px)
 * and encoded as WebP (JPEG where WebP encoding isn't available), so Drive keeps a light image.
 * GIFs are uploaded as they are, to keep animation.
 */
const MAX_SIDE = 1200;
const MAX_INPUT = 25 * 1024 * 1024;

export async function prepareCover(file: File, maxSide = MAX_SIDE): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new Error("Elegí un archivo de imagen");
  if (file.size > MAX_INPUT) throw new Error("La imagen supera los 25 MB");
  if (file.type === "image/gif" && file.size <= 8 * 1024 * 1024) return file;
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
  const webp = await encode("image/webp");
  if (webp && webp.type === "image/webp") return webp;
  const jpeg = await encode("image/jpeg");
  if (!jpeg) throw new Error("No se pudo convertir la imagen");
  return jpeg;
}
