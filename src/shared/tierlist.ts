import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

/**
 * Tierlists (0.4.3): a document kind of their own, edited by the app (not WordCraft).
 *
 * The file is a zip, `<title>.tierlist`, stored and synced like any document (this PC, «Miiseik
 * documentos», Drive, history):
 *   tierlist.json   { format, version, rows, pool, items, size, showNames }
 *   images/<id>.<ext>   the pictures, already made small by the app (WebP or PNG)
 * Rows hold item ids in order; `pool` is «Sin clasificar». Anything unknown is ignored and anything
 * broken is repaired on reading (an item in two places, a missing picture, a bad color…).
 */

export const TIERLIST_EXT = "tierlist";
export const TIERLIST_MIME = "application/vnd.miiseik.tierlist+zip";
const FORMAT = "miiseik-tierlist";
const JSON_NAME = "tierlist.json";

export type TierSize = "s" | "m" | "l";

export interface TierItem {
  id: string;
  name: string;
  /** Path of its picture in the zip (`images/<id>.webp`), or null for a text-only item. */
  image: string | null;
}

export interface TierRow {
  id: string;
  label: string;
  color: string;
  items: string[];
}

export interface TierlistData {
  format: typeof FORMAT;
  version: 1;
  rows: TierRow[];
  pool: string[];
  items: Record<string, TierItem>;
  size: TierSize;
  showNames: boolean;
}

export interface TierlistFile {
  data: TierlistData;
  /** Picture bytes by path. */
  images: Record<string, Uint8Array>;
}

/** TierMaker's familiar colors, light enough for dark text in both themes. */
export const TIER_COLORS = ["#ff7f7f", "#ffbf7f", "#ffdf7f", "#ffff7f", "#bfff7f", "#7fff7f", "#7fffff", "#7fbfff", "#7f7fff", "#ff7fff", "#bf7fbf", "#cfcfcf"];

export const MAX_ROWS = 30;
export const MAX_ITEMS = 600;
export const MAX_LABEL = 40;
export const MAX_NAME = 60;

export function newId(): string {
  const abc = "abcdefghijkmnopqrstuvwxyz23456789";
  let s = "";
  const rnd = typeof crypto !== "undefined" && crypto.getRandomValues ? crypto.getRandomValues(new Uint8Array(10)) : null;
  for (let i = 0; i < 10; i++) s += abc[(rnd ? rnd[i] : Math.floor(Math.random() * 256)) % abc.length];
  return s;
}

export function defaultTierlist(): TierlistData {
  const rows = (
    [
      ["S", TIER_COLORS[0]],
      ["A", TIER_COLORS[1]],
      ["B", TIER_COLORS[2]],
      ["C", TIER_COLORS[3]],
      ["D", TIER_COLORS[4]],
    ] as const
  ).map(([label, color]) => ({ id: newId(), label, color, items: [] as string[] }));
  return { format: FORMAT, version: 1, rows, pool: [], items: {}, size: "m", showNames: true };
}

/** A tierlist file's bytes. Only pictures some item uses go in. */
export function packTierlist(file: TierlistFile): Uint8Array {
  const data = normalize(file.data, file.images);
  const entries: Zippable = { [JSON_NAME]: [strToU8(JSON.stringify(data)), { level: 6 }] };
  for (const item of Object.values(data.items)) {
    if (item.image && file.images[item.image]) entries[item.image] = [file.images[item.image], { level: 0 }];
  }
  return zipSync(entries);
}

/** Reads a tierlist file; throws if it isn't one. */
export function unpackTierlist(bytes: Uint8Array): TierlistFile {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("El archivo no es una tierlist (no se pudo abrir)");
  }
  const raw = files[JSON_NAME];
  if (!raw) throw new Error("El archivo no es una tierlist (le falta tierlist.json)");
  let parsed: unknown;
  try {
    parsed = JSON.parse(strFromU8(raw));
  } catch {
    throw new Error("La tierlist está dañada (tierlist.json no se puede leer)");
  }
  const images: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(files)) if (name.startsWith("images/")) images[name] = data;
  return { data: normalize(parsed, images), images };
}

/** Whether a tierlist file has no items (an emptied one: the version before it is kept for good). */
export function tierlistIsEmpty(bytes: Uint8Array): boolean {
  try {
    return Object.keys(unpackTierlist(bytes).data.items).length === 0;
  } catch {
    return false;
  }
}

/** The bytes of a new tierlist with the usual rows (S, A, B, C, D). */
export function blankTierlistBytes(): Uint8Array {
  return packTierlist({ data: defaultTierlist(), images: {} });
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max) : "");
const isId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v);

/** A well-formed tierlist from whatever was read: every item in exactly one place, nothing dangling. */
export function normalize(input: unknown, images: Record<string, Uint8Array>): TierlistData {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const items: Record<string, TierItem> = {};
  const rawItems = (src.items && typeof src.items === "object" ? src.items : {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(rawItems)) {
    if (Object.keys(items).length >= MAX_ITEMS) break;
    const v = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
    const id = isId(v.id) ? v.id : key;
    if (!isId(id) || items[id]) continue;
    const image = typeof v.image === "string" && /^images\/[A-Za-z0-9_.-]{1,60}$/.test(v.image) && images[v.image] ? v.image : null;
    const name = str(v.name, MAX_NAME);
    if (!image && !name.trim()) continue;
    items[id] = { id, name, image };
  }
  const placed = new Set<string>();
  const take = (list: unknown): string[] => {
    const out: string[] = [];
    for (const id of Array.isArray(list) ? list : []) {
      if (isId(id) && items[id] && !placed.has(id)) {
        placed.add(id);
        out.push(id);
      }
    }
    return out;
  };
  const rows: TierRow[] = [];
  const seenRows = new Set<string>();
  for (const r of Array.isArray(src.rows) ? src.rows : []) {
    if (rows.length >= MAX_ROWS) break;
    const row = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    let id = isId(row.id) && !seenRows.has(row.id) ? row.id : newId();
    while (seenRows.has(id)) id = newId();
    seenRows.add(id);
    const color = typeof row.color === "string" && /^#[0-9a-fA-F]{6}$/.test(row.color) ? row.color.toLowerCase() : TIER_COLORS[rows.length % TIER_COLORS.length];
    rows.push({ id, label: str(row.label, MAX_LABEL), color, items: take(row.items) });
  }
  const pool = take(src.pool);
  // An item nowhere (an older or edited file) goes back to «Sin clasificar».
  for (const id of Object.keys(items)) if (!placed.has(id)) pool.push(id);
  const size: TierSize = src.size === "s" || src.size === "l" ? src.size : "m";
  return { format: FORMAT, version: 1, rows, pool, items, size, showNames: src.showNames !== false };
}
