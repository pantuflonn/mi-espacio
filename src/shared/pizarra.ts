import { strFromU8, strToU8 } from "fflate";

/**
 * Pizarras (0.4.9): a whiteboard to sketch an idea or explain something, with shapes, arrows, free
 * drawing, text and equations. Edited by the app with Excalidraw (MIT), not WordCraft.
 *
 * The file, `<title>.pizarra`, is Excalidraw's own JSON scene, stored and synced like any document
 * (this PC, «Miiseik documentos», Drive, history). Renamed to `.excalidraw` it opens on
 * excalidraw.com too:
 *   { type: "excalidraw", version: 2, source, elements: [...], appState: {...}, files: {...} }
 * Pictures and equations live in `files` (data URLs). An equation is an SVG picture whose element
 * keeps its LaTeX in `customData.latex`, so it can be edited again.
 *
 * Here only what the server needs: a blank board, a check that a file is one, and whether it is
 * empty. Repairing a scene is Excalidraw's job (`restore`) when it opens it.
 */

export const PIZARRA_EXT = "pizarra";
export const PIZARRA_MIME = "application/vnd.miiseik.pizarra+json";
/** Pictures make boards big; past this it is refused (a broken or wrong file, or far too many photos). */
export const MAX_PIZARRA_BYTES = 80 * 1024 * 1024;
export const PIZARRA_SOURCE = "https://miiseik.pages.dev";

export interface PizarraScene {
  type: "excalidraw";
  version: number;
  source?: string;
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

/** A new board: nothing on it, a white background (Excalidraw shows it dark in the dark theme). */
export function blankPizarra(): PizarraScene {
  return { type: "excalidraw", version: 2, source: PIZARRA_SOURCE, elements: [], appState: { viewBackgroundColor: "#ffffff", gridSize: 20 }, files: {} };
}

export function packPizarra(scene: PizarraScene): Uint8Array {
  return strToU8(JSON.stringify(scene));
}

export function blankPizarraBytes(): Uint8Array {
  return packPizarra(blankPizarra());
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** The scene in a .pizarra file, or an error in words if it isn't one. */
export function parsePizarra(bytes: Uint8Array): PizarraScene {
  if (bytes.byteLength > MAX_PIZARRA_BYTES) throw new Error(`La pizarra es demasiado grande (más de ${Math.round(MAX_PIZARRA_BYTES / 1024 / 1024)} MB)`);
  let raw: unknown;
  try {
    raw = JSON.parse(strFromU8(bytes));
  } catch {
    throw new Error("La pizarra está dañada (no se puede leer)");
  }
  if (!isObject(raw) || raw.type !== "excalidraw" || !Array.isArray(raw.elements)) throw new Error("Ese archivo no es una pizarra");
  if (raw.elements.some((e) => !isObject(e) || typeof e.type !== "string" || typeof e.id !== "string")) throw new Error("La pizarra está dañada (un elemento no se puede leer)");
  if (raw.files !== undefined && !isObject(raw.files)) throw new Error("La pizarra está dañada (las imágenes no se pueden leer)");
  return {
    type: "excalidraw",
    version: typeof raw.version === "number" ? raw.version : 2,
    source: typeof raw.source === "string" ? raw.source : undefined,
    elements: raw.elements as Record<string, unknown>[],
    appState: isObject(raw.appState) ? raw.appState : {},
    files: isObject(raw.files) ? raw.files : {},
  };
}

/** Nothing on the board (everything deleted counts as nothing). Unreadable files are not «empty». */
export function pizarraIsEmpty(bytes: Uint8Array): boolean {
  try {
    return parsePizarra(bytes).elements.every((e) => e.isDeleted === true);
  } catch {
    return false;
  }
}
