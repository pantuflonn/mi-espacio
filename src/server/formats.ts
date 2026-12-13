import { strFromU8, unzipSync } from "fflate";
import { PIZARRA_EXT, PIZARRA_MIME, pizarraIsEmpty } from "@/shared/pizarra";
import { TIERLIST_EXT, TIERLIST_MIME, tierlistIsEmpty } from "@/shared/tierlist";

/** Document formats: MIME types, and which ones WordCraft can open and save. */

export const MIME: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  docm: "application/vnd.ms-word.document.macroEnabled.12",
  dotx: "application/vnd.openxmlformats-officedocument.wordprocessingml.template",
  dotm: "application/vnd.ms-word.template.macroEnabled.12",
  doc: "application/msword",
  dot: "application/msword",
  odt: "application/vnd.oasis.opendocument.text",
  ott: "application/vnd.oasis.opendocument.text-template",
  fodt: "application/vnd.oasis.opendocument.text-flat-xml",
  rtf: "application/rtf",
  txt: "text/plain",
  md: "text/markdown",
  html: "text/html",
  htm: "text/html",
  tex: "application/x-tex",
  pdf: "application/pdf",
  png: "image/png",
  [TIERLIST_EXT]: TIERLIST_MIME,
  [PIZARRA_EXT]: PIZARRA_MIME,
};

/** Formats WordCraft opens for editing (its File › Open list, apps/wordcraft-web/src/web.rs). */
export const EDITABLE = new Set(["docx", "docm", "dotx", "dotm", "doc", "dot", "odt", "ott", "fodt", "rtf", "txt", "md", "html", "htm", "tex"]);

/** Formats WordCraft saves back in place without losing formatting (its `keeps_everything`). */
export const KEEPS_EVERYTHING = new Set(["docx", "docm", "dotx", "dotm", "odt", "ott", "fodt", "rtf"]);

/** Formats the app edits itself, not WordCraft: tierlists (src/shared/tierlist.ts) and pizarras (src/shared/pizarra.ts). */
export const APP_EDITED = new Set([TIERLIST_EXT, PIZARRA_EXT]);

/** Formats that can be stored in a folder: the editable ones, the app's own, plus PDF and PNG (view and download only). */
export const STORABLE = new Set([...EDITABLE, ...APP_EDITED, "pdf", "png"]);

/** What a document is for the app: text for WordCraft, a tierlist, a pizarra, or a file to view. */
export function docKind(ext: string): "text" | "tierlist" | "pizarra" | "file" {
  if (EDITABLE.has(ext)) return "text";
  if (ext === TIERLIST_EXT) return "tierlist";
  if (ext === PIZARRA_EXT) return "pizarra";
  return "file";
}

export function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(name);
  return m ? m[1].toLowerCase() : "";
}

export function splitName(name: string): { title: string; ext: string } {
  const ext = extOf(name);
  const title = ext ? name.slice(0, -(ext.length + 1)) : name;
  return { title: title.trim() || "Sin título", ext };
}

export function mimeFor(ext: string): string {
  return MIME[ext] ?? "application/octet-stream";
}

/** Names: no path separators or control characters, at most 200 characters. */
export function cleanName(raw: string): string {
  const name = raw
    .replace(/[\u0000-\u001f\u007f/\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return name;
}

/**
 * Whether a saved file has no text at all (an emptied document). Used to keep the version it
 * replaces for good, so deleting everything or undoing too far never loses work. Unknown or
 * unreadable files count as not empty.
 */
export function isEmptyDocument(bytes: Buffer, ext: string): boolean {
  try {
    if (ext === "txt" || ext === "md") return bytes.toString("utf8").trim().length === 0;
    if (ext === TIERLIST_EXT) return tierlistIsEmpty(new Uint8Array(bytes));
    if (ext === PIZARRA_EXT) return pizarraIsEmpty(new Uint8Array(bytes));
    if (ext === "docx" || ext === "docm" || ext === "dotx" || ext === "dotm" || ext === "odt" || ext === "ott") {
      if (bytes.length > 50 * 1024 * 1024) return false;
      const part = ext.startsWith("o") ? "content.xml" : "word/document.xml";
      const files = unzipSync(new Uint8Array(bytes), { filter: (f) => f.name === part });
      const xml = files[part];
      if (!xml) return false;
      const body = strFromU8(xml);
      // Text runs, or anything drawn (pictures, shapes, tables) counts as content.
      if (/<(w:drawing|w:pict|w:tbl|draw:frame|table:table)\b/.test(body)) return false;
      const text = ext.startsWith("o")
        ? body.replace(/<text:tab\/>|<text:s[^>]*\/>/g, " ").replace(/<[^>]+>/g, "")
        : [...body.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
      return text.trim().length === 0;
    }
  } catch {
    return false;
  }
  return false;
}
