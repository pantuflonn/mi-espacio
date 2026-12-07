"use client";

import type { TierlistData } from "@/shared/tierlist";

/** Longest side of a picture kept in a tierlist: enough for the largest tiles on a 3× screen. */
const MAX_SIDE = 360;

/** A picture made small for the tierlist: WebP (or PNG where WebP can't be written). */
export async function shrinkImage(file: Blob): Promise<{ bytes: Uint8Array; ext: "webp" | "png" }> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bitmap, 0, 0, w, h);
    const webp = await toBlob(canvas, "image/webp", 0.86);
    if (webp && webp.type === "image/webp") return { bytes: new Uint8Array(await webp.arrayBuffer()), ext: "webp" };
    const png = await toBlob(canvas, "image/png");
    if (!png) throw new Error("no se pudo convertir la imagen");
    return { bytes: new Uint8Array(await png.arrayBuffer()), ext: "png" };
  } finally {
    bitmap.close();
  }
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export function mimeOf(path: string): string {
  return path.endsWith(".png") ? "image/png" : path.endsWith(".jpg") || path.endsWith(".jpeg") ? "image/jpeg" : "image/webp";
}

/** A name for an item from its file: without the extension; a pasted «image.png» gets none. */
export function nameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[A-Za-z0-9]{1,5}$/, "").trim();
  return /^(image|imagen|clipboard|screenshot)$/i.test(base) ? "" : base.slice(0, 60);
}

/**
 * The tierlist as a picture (PNG) to share or use as the card's cover: the title, then each row
 * with its label and its items, in the app's font. «Sin clasificar» isn't drawn.
 */
export async function renderTierlistPng(data: TierlistData, images: Record<string, Uint8Array>, title: string, width = 1200, fitHeight?: number): Promise<Blob> {
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  // With `fitHeight` (the card's cover, which is upright): the biggest tiles that fit in that height.
  const LABEL = Math.round(width * (fitHeight ? 0.2 : 0.11));
  const TITLE_H = Math.round(width * (fitHeight ? 0.08 : 0.055));
  const FOOT_H = Math.round(width * 0.022);
  const SEP = 2;
  const layout = (tile: number) => {
    const perLine = Math.max(1, Math.floor((width - LABEL) / tile));
    const rows = data.rows.map((r) => ({ row: r, lines: Math.max(1, Math.ceil(r.items.length / perLine)) }));
    return { perLine, rows, height: TITLE_H + rows.reduce((h, r) => h + r.lines * tile + SEP, 0) + FOOT_H };
  };
  let TILE = Math.round(width * 0.085);
  if (fitHeight) {
    TILE = 12;
    for (let t = Math.round(width * 0.3); t > 12; t--) {
      if (layout(t).height <= fitHeight) {
        TILE = t;
        break;
      }
    }
  }
  const { perLine, rows, height: needed } = layout(TILE);
  const height = Math.max(needed, fitHeight ?? 0);

  const bitmaps = new Map<string, ImageBitmap>();
  await Promise.all(
    data.rows
      .flatMap((r) => r.items)
      .map(async (id) => {
        const path = data.items[id]?.image;
        if (!path || !images[path] || bitmaps.has(path)) return;
        try {
          bitmaps.set(path, await createImageBitmap(new Blob([images[path] as BlobPart], { type: mimeOf(path) })));
        } catch {
          /* drawn as its name */
        }
      }),
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#121214";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#f2f2f4";
  ctx.font = `700 ${Math.round(TITLE_H * 0.46)}px ${font}`;
  ctx.textBaseline = "middle";
  ctx.fillText(ellipsize(ctx, title, width - 32), 16, TITLE_H / 2);

  let y = TITLE_H;
  for (const { row, lines } of rows) {
    const h = lines * TILE;
    ctx.fillStyle = row.color;
    ctx.fillRect(0, y, LABEL, h);
    ctx.fillStyle = "#1f1f23";
    ctx.fillRect(LABEL, y, width - LABEL, h);
    // The label, as big as it fits.
    ctx.fillStyle = "#1b1b1d";
    const size = row.label.length <= 2 ? 0.42 : row.label.length <= 6 ? 0.24 : 0.15;
    ctx.font = `700 ${Math.round(Math.min(TILE, LABEL) * size)}px ${font}`;
    ctx.textAlign = "center";
    drawLines(ctx, wrap(ctx, row.label, LABEL - 12), LABEL / 2, y + h / 2, Math.round(Math.min(TILE, LABEL) * size * 1.15));
    ctx.textAlign = "left";
    row.items.forEach((id, i) => {
      const item = data.items[id];
      if (!item) return;
      const x = LABEL + (i % perLine) * TILE;
      const ty = y + Math.floor(i / perLine) * TILE;
      const bmp = item.image ? bitmaps.get(item.image) : undefined;
      if (bmp) {
        // Cover the tile, cropped to its center.
        const s = Math.max(TILE / bmp.width, TILE / bmp.height);
        const sw = TILE / s;
        const sh = TILE / s;
        ctx.drawImage(bmp, (bmp.width - sw) / 2, (bmp.height - sh) / 2, sw, sh, x + 1, ty + 1, TILE - 2, TILE - 2);
        if (data.showNames && item.name) {
          const cap = Math.round(TILE * 0.2);
          ctx.fillStyle = "rgba(0,0,0,0.62)";
          ctx.fillRect(x + 1, ty + TILE - 1 - cap, TILE - 2, cap);
          ctx.fillStyle = "#ffffff";
          ctx.font = `600 ${Math.round(cap * 0.58)}px ${font}`;
          ctx.textAlign = "center";
          ctx.fillText(ellipsize(ctx, item.name, TILE - 8), x + TILE / 2, ty + TILE - 1 - cap / 2);
          ctx.textAlign = "left";
        }
      } else {
        ctx.fillStyle = "#3a3a42";
        ctx.fillRect(x + 1, ty + 1, TILE - 2, TILE - 2);
        ctx.fillStyle = "#f2f2f4";
        ctx.font = `600 ${Math.round(TILE * 0.13)}px ${font}`;
        ctx.textAlign = "center";
        drawLines(ctx, wrap(ctx, item.name, TILE - 10).slice(0, 4), x + TILE / 2, ty + TILE / 2, Math.round(TILE * 0.16));
        ctx.textAlign = "left";
      }
    });
    y += h;
    ctx.fillStyle = "#121214";
    ctx.fillRect(0, y, width, SEP);
    y += SEP;
  }
  ctx.fillStyle = "rgba(255,255,255,0.38)";
  ctx.font = `500 ${Math.round(FOOT_H * 0.55)}px ${font}`;
  ctx.textAlign = "right";
  ctx.fillText("Miiseik", width - 12, height - FOOT_H / 2);
  for (const b of bitmaps.values()) b.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("No se pudo crear la imagen"))), "image/png"));
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width <= max || !line) line = next;
    else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => ellipsize(ctx, l, max));
}

function drawLines(ctx: CanvasRenderingContext2D, lines: string[], cx: number, cy: number, lineH: number) {
  const top = cy - ((lines.length - 1) * lineH) / 2;
  lines.forEach((l, i) => ctx.fillText(l, cx, top + i * lineH));
}
