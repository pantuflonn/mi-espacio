import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config } from "./config";

/**
 * The fonts installed on this computer, for the editor (local mode only: the server runs on the
 * person's own PC). WordCraft in the browser only has the fonts it bundles, so a document that asks
 * for Aptos, Calibri or Arial shows a warning and is drawn in another font. The editor asks for the
 * families a document is missing (`font.missing`) and this module finds their files by the names
 * inside them (the `name` table), so `font.add` can install them. Files are only ever looked up in
 * the system font folders; the browser never names a path.
 *
 * On Windows, Microsoft Office's own fonts count too: Office downloads the fonts its documents use
 * ("cloud fonts": Aptos, Word's default, among them) into the user's profile instead of installing
 * them in Windows, so a PC with Word can have Aptos without Windows listing it. They are used only
 * for families Windows doesn't have, and only on this PC (the server hands them to the editor
 * running in this same computer's browser).
 */

/** Largest font file handed to the editor (WordCraft accepts up to 50 MB). */
const MAX_FILE_BYTES = 30 * 1024 * 1024;
/** Most files and bytes one family request returns. */
const MAX_FILES = 12;
const MAX_TOTAL_BYTES = 60 * 1024 * 1024;
/** How long a scan is reused before a family it doesn't know makes it look again (fonts installed meanwhile). */
const RESCAN_AFTER_MS = 30_000;
const FONT_EXT = /\.(ttf|otf|ttc)$/i;

export function systemFontsAvailable(): boolean {
  return config.storageMode === "local";
}

/** The folders fonts are installed in, on Windows, macOS and Linux. */
function fontDirs(): string[] {
  const home = os.homedir();
  if (process.platform === "win32") {
    const windir = process.env.WINDIR ?? process.env.SystemRoot ?? "C:\\Windows";
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    return [path.join(windir, "Fonts"), path.join(local, "Microsoft", "Windows", "Fonts")];
  }
  if (process.platform === "darwin") return ["/System/Library/Fonts", "/Library/Fonts", path.join(home, "Library", "Fonts")];
  return ["/usr/share/fonts", "/usr/local/share/fonts", path.join(home, ".local", "share", "fonts"), path.join(home, ".fonts")];
}

/** Microsoft Office's cloud fonts (Windows): `%LOCALAPPDATA%\Microsoft\FontCache\<n>\CloudFonts\<family>\*.ttf`. */
function officeCloudFontDirs(): string[] {
  if (process.platform !== "win32") return [];
  const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  const cache = path.join(local, "Microsoft", "FontCache");
  try {
    return fs
      .readdirSync(cache, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => path.join(cache, e.name, "CloudFonts"))
      .filter((dir) => fs.existsSync(dir));
  } catch {
    return [];
  }
}

export type FontNames = { family: string[]; typographic: string[] };
/** Reads `length` bytes at `pos` (fewer at the end of the file). */
type Reader = (pos: number, length: number) => Buffer;

function utf16be(buf: Buffer, start: number, length: number): string {
  let s = "";
  for (let i = start; i + 1 < start + length; i += 2) s += String.fromCharCode(buf.readUInt16BE(i));
  return s;
}

/** Word's family (name ID 1, "Calibri Light") and the typographic family (name ID 16, "Calibri") of a `name` table. */
function namesFromTable(t: Buffer, out: FontNames) {
  if (t.length < 6) return;
  const count = t.readUInt16BE(2);
  const strings = t.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    if (r + 12 > t.length) break;
    const platform = t.readUInt16BE(r);
    const nameId = t.readUInt16BE(r + 6);
    if (nameId !== 1 && nameId !== 16) continue;
    const length = t.readUInt16BE(r + 8);
    const start = strings + t.readUInt16BE(r + 10);
    if (start + length > t.length) continue;
    const name = (platform === 3 || platform === 0 ? utf16be(t, start, length) : t.toString("latin1", start, start + length)).trim();
    if (!name) continue;
    const list = nameId === 1 ? out.family : out.typographic;
    if (!list.includes(name)) list.push(name);
  }
}

/** The `name` table of the sfnt (one font) starting at `offset`. */
function nameTable(read: Reader, offset: number): Buffer | null {
  const head = read(offset, 12);
  if (head.length < 12) return null;
  const numTables = head.readUInt16BE(4);
  if (numTables === 0 || numTables > 512) return null;
  const dir = read(offset + 12, numTables * 16);
  for (let t = 0; t + 16 <= dir.length; t += 16) {
    if (dir.toString("latin1", t, t + 4) !== "name") continue;
    const at = dir.readUInt32BE(t + 8);
    const length = dir.readUInt32BE(t + 12);
    return length > 0 && length <= 4 * 1024 * 1024 ? read(at, length) : null;
  }
  return null;
}

/** The family names of a font's faces (a .ttc holds several), reading only what they need. Empty when it isn't a font. */
export function fontNamesWith(read: Reader): FontNames {
  const out: FontNames = { family: [], typographic: [] };
  const head = read(0, 12);
  if (head.length < 12) return out;
  const tag = head.toString("latin1", 0, 4);
  const offsets: number[] = [];
  if (tag === "ttcf") {
    const n = Math.min(head.readUInt32BE(8), 64);
    const list = read(12, n * 4);
    for (let i = 0; i + 4 <= list.length; i += 4) offsets.push(list.readUInt32BE(i));
  } else if (tag === "OTTO" || tag === "true" || head.readUInt32BE(0) === 0x00010000) {
    offsets.push(0);
  }
  for (const o of offsets) {
    const t = nameTable(read, o);
    if (t) namesFromTable(t, out);
  }
  return out;
}

/** The same, for a font file already in memory. */
export function fontNames(buf: Buffer): FontNames {
  return fontNamesWith((pos, length) => buf.subarray(pos, Math.min(buf.length, pos + length)));
}

function readNames(file: string): FontNames {
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    if (fs.fstatSync(fd).size > MAX_FILE_BYTES) return { family: [], typographic: [] };
    const handle = fd;
    return fontNamesWith((pos, length) => {
      const b = Buffer.alloc(length);
      return b.subarray(0, fs.readSync(handle, b, 0, length, pos));
    });
  } catch {
    return { family: [], typographic: [] };
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

type Index = { byFamily: Map<string, string[]>; byTypographic: Map<string, string[]>; at: number };
let index: Index | null = null;

function add(map: Map<string, string[]>, name: string, file: string) {
  const key = name.toLowerCase();
  const list = map.get(key) ?? [];
  if (!list.includes(file)) list.push(file);
  map.set(key, list);
}

function listFontFiles(dir: string, depth = 0, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory() && depth < 3) listFontFiles(full, depth + 1, out);
    else if (e.isFile() && FONT_EXT.test(e.name)) out.push(full);
  }
  return out;
}

function scanDirs(dirs: string[]): Omit<Index, "at"> {
  const byFamily = new Map<string, string[]>();
  const byTypographic = new Map<string, string[]>();
  for (const dir of dirs) {
    for (const file of listFontFiles(dir)) {
      const names = readNames(file);
      for (const n of names.family) add(byFamily, n, file);
      for (const n of names.typographic) add(byTypographic, n, file);
    }
  }
  return { byFamily, byTypographic };
}

/** Adds to `base` the families of `extra` it doesn't have; a family `base` has keeps only its own files. */
export function addMissingFamilies(base: Map<string, string[]>, extra: Map<string, string[]>): Map<string, string[]> {
  for (const [key, files] of extra) if (!base.has(key)) base.set(key, files);
  return base;
}

function scan(): Index {
  const installed = scanDirs(fontDirs());
  const office = scanDirs(officeCloudFontDirs());
  return {
    byFamily: addMissingFamilies(installed.byFamily, office.byFamily),
    byTypographic: addMissingFamilies(installed.byTypographic, office.byTypographic),
    at: Date.now(),
  };
}

/** Word's family name first ("Calibri" → its four faces), else the typographic family. */
function filesFor(idx: Index, family: string): string[] {
  const key = family.toLowerCase();
  return idx.byFamily.get(key) ?? idx.byTypographic.get(key) ?? [];
}

/** A family name as a document writes it ("Aptos", "Calibri;Arial"): the first name, trimmed. */
export function cleanFamily(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = raw.split(";")[0]?.trim() ?? "";
  if (!name || name.length > 100 || /[\u0000-\u001f\\/]/.test(name)) return null;
  return name;
}

/** The installed files of `family` (base name and bytes), or an empty list when it isn't installed. */
export function systemFontFiles(family: string): { name: string; bytes: Buffer }[] {
  if (!index) index = scan();
  let files = filesFor(index, family);
  if (files.length === 0 && Date.now() - index.at > RESCAN_AFTER_MS) {
    index = scan();
    files = filesFor(index, family);
  }
  const out: { name: string; bytes: Buffer }[] = [];
  let total = 0;
  for (const file of files.slice(0, MAX_FILES)) {
    try {
      const bytes = fs.readFileSync(file);
      if (bytes.length > MAX_FILE_BYTES || total + bytes.length > MAX_TOTAL_BYTES) continue;
      total += bytes.length;
      out.push({ name: path.basename(file), bytes });
    } catch {
      // A file Windows is still installing, or one that went away: skip it.
    }
  }
  return out;
}

/** For tests: forget the scan. */
export function resetSystemFontIndex() {
  index = null;
}
