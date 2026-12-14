"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI, ExcalidrawProps } from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement, ExcalidrawImageElement, FileId } from "@excalidraw/excalidraw/element/types";
import type { DocumentDTO } from "@/shared/types";
import { PIZARRA_EXT, parsePizarra } from "@/shared/pizarra";
import { errorMessage } from "../api";
import { getPendingEntry, sync } from "../editor/sync";
import { useToast } from "../components/Toasts";
import { EquationDialog, type EquationValue } from "./EquationDialog";
import { COVER_EVENT } from "./events";

/**
 * The pizarra (0.4.9): a whiteboard to sketch an idea or explain something, made with Excalidraw
 * (MIT) — shapes, arrows, free drawing, text, pictures — plus equations (EquationDialog, MathJax).
 *
 * - Every change is saved a moment later through the same outbox as the other editors (sync.ts):
 *   kept in this PC first, then uploaded; a conflict becomes a copy, never overwrites.
 * - The board's picture becomes the card's cover a few seconds after each change (and on leaving),
 *   unless the card has a cover of your own.
 * - Double click or Enter on an equation opens it in «Editar ecuación» (instead of cropping a picture).
 * - Its fonts come from this app (public/excalidraw/fonts, copied by scripts/excalidraw-fuentes.mjs),
 *   never from the internet, so it works offline and within the page's security rules.
 */

if (typeof window !== "undefined") {
  (window as unknown as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";
  // Excalidraw lists a copy of each font on esm.sh after ours: the page's rules block it anyway
  // (with an error per font). It is taken out, so only this app's copy is ever asked for.
  const w = window as unknown as { FontFace: typeof FontFace; __miiseikFontFace?: boolean };
  if (!w.__miiseikFontFace) {
    w.__miiseikFontFace = true;
    const Native = w.FontFace;
    const CDN = /,?\s*url\((["']?)https:\/\/esm\.sh\/[^)]*\)(\s*format\([^)]*\))?/g;
    const Local = function (family: string, source: string | BufferSource, descriptors?: FontFaceDescriptors) {
      const src = typeof source === "string" && source.includes("esm.sh") ? source.replace(CDN, "").replace(/^\s*,\s*/, "") : source;
      return new Native(family, src, descriptors);
    } as unknown as typeof FontFace;
    Local.prototype = Native.prototype;
    w.FontFace = Local;
  }
}

type ExcalidrawModule = typeof import("@excalidraw/excalidraw");
let excalidrawModule: Promise<ExcalidrawModule> | null = null;

/** The browser's file-picker API (File System Access), hidden from Excalidraw while it loads. */
const PICKERS = ["showOpenFilePicker", "showSaveFilePicker", "showDirectoryPicker"] as const;

/**
 * Excalidraw opens pictures (and saves «Guardar como imagen») with `browser-fs-access`, which picks
 * the browser's file-picker API when it exists, once, as it loads. The desktop app's window refuses
 * that API (it grants no file-system permission), so «Insertar imagen» did nothing (14-dic). With
 * the API hidden while Excalidraw loads, it keeps the ordinary file box (`<input type=file>`) and a
 * normal download, which work in the app and in any browser. The API comes back right after, for
 * the rest of the app. Returns the function that puts it back.
 */
function hideFilePickers(): () => void {
  const undo: (() => void)[] = [];
  for (const name of PICKERS) {
    let owner: object | null = window;
    while (owner && !Object.prototype.hasOwnProperty.call(owner, name)) owner = Object.getPrototypeOf(owner) as object | null;
    if (!owner) continue;
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    if (!descriptor?.configurable) continue;
    delete (owner as Record<string, unknown>)[name];
    const where = owner;
    undo.push(() => Object.defineProperty(where, name, descriptor));
  }
  return () => undo.forEach((put) => put());
}

/** Excalidraw (and its styles) load the first time a pizarra opens, not with the rest of the app. */
function loadExcalidraw(): Promise<ExcalidrawModule> {
  excalidrawModule ??= (async () => {
    const restore = hideFilePickers();
    try {
      const [m] = await Promise.all([import("@excalidraw/excalidraw"), import("@excalidraw/excalidraw/index.css")]);
      return m;
    } finally {
      restore();
    }
  })();
  return excalidrawModule;
}

const SAVE_AFTER_MS = 900;
const COVER_W = 600;
const COVER_H = 800;
const COVER_AFTER_MS = 4000;
const EQUATION = "ecuacion";

interface EquationData {
  kind: typeof EQUATION;
  latex: string;
  size: EquationValue["size"];
  /** The picture's size when it was made: a resize by hand is kept when it is edited. */
  baseWidth: number;
}

function equationOf(el: ExcalidrawElement | undefined): EquationData | null {
  const c = el?.customData as Partial<EquationData> | undefined;
  return el?.type === "image" && c?.kind === EQUATION && typeof c.latex === "string" ? (c as EquationData) : null;
}

function newId(): string {
  const abc = "abcdefghijkmnopqrstuvwxyz23456789";
  let s = "";
  for (const b of crypto.getRandomValues(new Uint8Array(20))) s += abc[b % abc.length];
  return s;
}

/** The app's theme as it looks now (light or dark), following Windows when it is «Sistema». */
function effectiveTheme(): "light" | "dark" {
  const pref = document.documentElement.dataset.themePref;
  if (pref === "light" || pref === "dark") return pref;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function useAppTheme(): "light" | "dark" {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  useEffect(() => {
    const update = () => setTheme(effectiveTheme());
    update();
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-pref"] });
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", update);
    return () => {
      mo.disconnect();
      mq.removeEventListener("change", update);
    };
  }, []);
  return theme;
}

/** What changes the drawing (not the selection, the zoom or the scroll). */
function signature(mod: ExcalidrawModule, elements: readonly ExcalidrawElement[], appState: Pick<AppState, "viewBackgroundColor">, files: BinaryFiles): string {
  return `${mod.getSceneVersion(elements)}|${elements.length}|${appState.viewBackgroundColor}|${Object.keys(files).length}`;
}

const AUTO_COVER_KEY = (docId: string) => `miiseik.pizarra.portada.${docId}`;


export function PizarraEditor({ doc, flushRef }: { doc: DocumentDTO; flushRef?: { current: (() => Promise<void>) | null } }) {
  const router = useRouter();
  const toast = useToast();
  const theme = useAppTheme();
  const [initial, setInitial] = useState<ExcalidrawProps["initialData"] | null>(null);
  const [lib, setLib] = useState<ExcalidrawModule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [equation, setEquation] = useState<{ edit: ExcalidrawImageElement | null; value: EquationValue | null } | null>(null);
  const [selectedEquation, setSelectedEquation] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mod = useRef<ExcalidrawModule | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const base = useRef(doc.contentVersion);
  const session = useRef(newId());
  const dirty = useRef(false);
  const coverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Whether the card's cover is the board's own picture (or there is none): then it follows the board. */
  const coverIsBoard = useRef(false);
  const selectedRef = useRef<string | null>(null);
  /**
   * The board as it was last seen (from onChange). Saving and the cover use this, not the API:
   * when the page is left, Excalidraw empties its scene before this component's cleanup runs, and
   * reading it then would save (or picture) an empty board.
   */
  const scene = useRef<{ elements: readonly ExcalidrawElement[]; appState: Partial<AppState>; files: BinaryFiles } | null>(null);
  const saved = useRef("");
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;

  // ---- open: unsaved work on this PC first, else the saved file ----
  useEffect(() => {
    let alive = true;
    setInitial(null);
    setError(null);
    (async () => {
      const [m, pending] = await Promise.all([loadExcalidraw(), getPendingEntry(doc.id).catch(() => undefined)]);
      mod.current = m;
      let bytes: Uint8Array;
      if (pending) {
        bytes = new Uint8Array(pending.bytes);
        base.current = pending.baseVersion;
      } else {
        const res = await fetch(`/api/documents/${doc.id}/content`, { cache: "no-store", credentials: "same-origin" });
        if (!res.ok) throw new Error(`No se pudo abrir la pizarra (${res.status})`);
        bytes = new Uint8Array(await res.arrayBuffer());
        base.current = doc.contentVersion;
      }
      const file = parsePizarra(bytes);
      // Excalidraw repairs anything odd in an older or hand-made file.
      const restored = m.restore(file as unknown as Parameters<ExcalidrawModule["restore"]>[0], null, null);
      if (!alive) return;
      saved.current = signature(m, restored.elements, restored.appState, restored.files);
      scene.current = { elements: restored.elements, appState: restored.appState, files: restored.files };
      coverIsBoard.current = !doc.hasCover;
      try {
        const v = localStorage.getItem(AUTO_COVER_KEY(doc.id));
        if (v !== null && doc.hasCover && v === String(doc.coverVersion ?? "")) coverIsBoard.current = true;
      } catch {
        /* no storage: only boards without a cover get one */
      }
      setLib(m);
      // A board with something on it and no cover yet (closed before it was made): made now.
      if (!doc.hasCover && restored.elements.some((e) => !e.isDeleted)) {
        coverTimer.current = setTimeout(() => {
          coverTimer.current = null;
          void coverFromBoard();
        }, COVER_AFTER_MS);
      }
      setInitial({ elements: restored.elements, appState: { ...restored.appState, viewBackgroundColor: restored.appState.viewBackgroundColor || "#ffffff" }, files: restored.files, scrollToContent: true });
    })().catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  // ---- saving ----
  const saveNow = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const m = mod.current;
    const now = scene.current;
    if (!dirty.current || !m || !now) return;
    dirty.current = false;
    const elements = now.elements.filter((e) => !e.isDeleted);
    saved.current = signature(m, now.elements, now.appState as AppState, now.files);
    const text = m.serializeAsJSON(elements, now.appState, now.files, "local");
    const bytes = new TextEncoder().encode(text);
    const d = docRef.current;
    try {
      await sync.enqueue({
        docId: d.id,
        fileName: `${d.title}.${PIZARRA_EXT}`,
        bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        baseVersion: base.current,
        editorSession: session.current,
        savedAt: Date.now(),
      });
    } catch (e) {
      dirty.current = true;
      toast.error(`No se pudo guardar la pizarra en este equipo: ${errorMessage(e)}`);
    }
  }, [toast]);

  const onChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      const m = mod.current;
      if (!m) return;
      // A board that suddenly has no elements at all is Excalidraw closing (deleting keeps them,
      // marked as deleted): never taken as the drawing.
      if (elements.length === 0 && (scene.current?.elements.length ?? 0) > 0) return;
      scene.current = { elements, appState, files };
      // The «Editar ecuación» button follows the selection.
      const ids = Object.keys(appState.selectedElementIds ?? {}).filter((id) => appState.selectedElementIds[id]);
      const one = ids.length === 1 ? elements.find((e) => e.id === ids[0]) : undefined;
      const eq = equationOf(one) ? one!.id : null;
      selectedRef.current = eq;
      setSelectedEquation((cur) => (cur === eq ? cur : eq));
      if (signature(m, elements, appState, files) === saved.current) return;
      dirty.current = true;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void saveNow(), SAVE_AFTER_MS);
      if (coverIsBoard.current) {
        if (coverTimer.current) clearTimeout(coverTimer.current);
        coverTimer.current = setTimeout(() => {
          coverTimer.current = null;
          void coverFromBoard();
        }, COVER_AFTER_MS);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [saveNow],
  );

  // ---- in step with the outbox: newer versions, and a conflict that became a copy ----
  useEffect(() => {
    const onSaved = (docId: string, d: DocumentDTO) => {
      if (docId === docRef.current.id) base.current = Math.max(base.current, d.contentVersion);
    };
    const onConflict = (docId: string, copy: DocumentDTO) => {
      if (docId !== docRef.current.id) return;
      toast.info(`Había una versión más nueva de la pizarra. Para no pisarla, tus cambios quedaron en “${copy.title}”.`);
      router.replace(`/documento/${copy.id}`);
    };
    sync.onSaved.add(onSaved);
    sync.onConflict.add(onConflict);
    return () => {
      sync.onSaved.delete(onSaved);
      sync.onConflict.delete(onConflict);
    };
  }, [router, toast]);

  // «Guardar en la PC» asks for what's pending before downloading.
  useEffect(() => {
    if (!flushRef) return;
    flushRef.current = saveNow;
    return () => {
      if (flushRef.current === saveNow) flushRef.current = null;
    };
  }, [flushRef, saveNow]);

  // ---- the card's cover: the board as it is ----
  const makeCover = useCallback(async (): Promise<Blob | null> => {
    const m = mod.current;
    const now = scene.current;
    if (!m || !now) return null;
    const elements = now.elements.filter((e) => !e.isDeleted);
    if (elements.length === 0) return null;
    const background = now.appState.viewBackgroundColor || "#ffffff";
    const board = await m.exportToCanvas({ elements, files: now.files, appState: { exportBackground: true, viewBackgroundColor: background, exportWithDarkMode: false }, maxWidthOrHeight: COVER_H, exportPadding: 24 });
    const canvas = document.createElement("canvas");
    canvas.width = COVER_W;
    canvas.height = COVER_H;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, COVER_W, COVER_H);
    const scale = Math.min(COVER_W / board.width, COVER_H / board.height, 2);
    const w = board.width * scale;
    const h = board.height * scale;
    ctx.drawImage(board, (COVER_W - w) / 2, (COVER_H - h) / 2, w, h);
    return new Promise((res) => canvas.toBlob((b) => res(b), "image/png"));
  }, []);

  const putCover = useCallback(async (blob: Blob, docId: string) => {
    coverIsBoard.current = true;
    const res = await fetch(`/api/documents/${docId}/cover`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: blob, credentials: "same-origin" });
    if (!res.ok) throw new Error(`No se pudo poner la portada (${res.status})`);
    const d = (await res.json().catch(() => null)) as Partial<DocumentDTO> | null;
    // The folder or Inicio on screen (the board was just left) shows the new cover.
    window.dispatchEvent(new CustomEvent(COVER_EVENT, { detail: { docId } }));
    try {
      localStorage.setItem(AUTO_COVER_KEY(docId), String(d?.coverVersion ?? ""));
    } catch {
      /* without storage it is just not updated by itself next time */
    }
  }, []);

  /** The cover follows the board (only when the card's cover is the board's own picture). */
  async function coverFromBoard() {
    if (!coverIsBoard.current) return;
    const id = docRef.current.id;
    try {
      const blob = await makeCover();
      if (blob) await putCover(blob, id);
    } catch (e) {
      // The cover is a nicety: it is tried again after the next change.
      console.warn("[pizarra] no se pudo poner la portada:", e);
    }
  }
  const coverOnLeave = () => {
    if (!coverTimer.current) return;
    clearTimeout(coverTimer.current);
    coverTimer.current = null;
    void coverFromBoard();
  };

  // Leaving the page or the app: what's pending is kept right away.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") void saveNow();
    };
    const onPageHide = () => void saveNow();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      void saveNow();
      coverOnLeave();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saveNow]);

  // ---- equations ----
  const openEquation = useCallback(() => {
    const a = apiRef.current;
    if (!a) return;
    const id = selectedRef.current;
    const el = id ? (a.getSceneElements().find((e) => e.id === id) as ExcalidrawImageElement | undefined) : undefined;
    const data = equationOf(el);
    setEquation(el && data ? { edit: el, value: { latex: data.latex, size: data.size } } : { edit: null, value: null });
  }, []);

  const placeEquation = useCallback(
    (value: EquationValue, picture: { dataURL: string; width: number; height: number }) => {
      const a = apiRef.current;
      const m = mod.current;
      if (!a || !m) return;
      const fileId = newId() as FileId;
      a.addFiles([{ id: fileId, dataURL: picture.dataURL as never, mimeType: "image/svg+xml", created: Date.now() }]);
      const data: EquationData = { kind: EQUATION, latex: value.latex, size: value.size, baseWidth: picture.width };
      const editing = equation?.edit ? (a.getSceneElements().find((e) => e.id === equation.edit!.id) as ExcalidrawImageElement | undefined) : undefined;
      let elements: readonly ExcalidrawElement[];
      let id: string;
      if (editing) {
        // Same place; a resize by hand is kept.
        const old = equationOf(editing);
        const scale = old && old.baseWidth > 0 ? editing.width / old.baseWidth : 1;
        const updated = m.newElementWith(editing, { fileId, width: picture.width * scale, height: picture.height * scale, customData: data, status: "saved" } as Partial<ExcalidrawImageElement>);
        id = editing.id;
        elements = a.getSceneElementsIncludingDeleted().map((e) => (e.id === id ? updated : e));
      } else {
        // In the middle of what is on screen.
        const s = a.getAppState();
        const z = s.zoom.value;
        const x = -s.scrollX + s.width / 2 / z - picture.width / 2;
        const y = -s.scrollY + s.height / 2 / z - picture.height / 2;
        const [el] = m.convertToExcalidrawElements([{ type: "image", fileId, x, y, width: picture.width, height: picture.height, customData: data, status: "saved" }]);
        id = el.id;
        elements = [...a.getSceneElementsIncludingDeleted(), el];
      }
      a.updateScene({ elements, appState: { selectedElementIds: { [id]: true } } as never, captureUpdate: m.CaptureUpdateAction.IMMEDIATELY });
      setEquation(null);
    },
    [equation],
  );

  const coverNow = async () => {
    setBusy(true);
    try {
      await saveNow();
      const blob = await makeCover();
      if (!blob) throw new Error("La pizarra está vacía");
      await putCover(blob, docRef.current.id);
      toast.info("Listo: la tarjeta de la pizarra muestra cómo quedó.");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className="pz pz--msg">
        <div className="notice notice--error">{error}</div>
      </div>
    );
  }
  if (!initial || !lib) return <div className="pz pz--msg">Abriendo la pizarra…</div>;
  const { Excalidraw, MainMenu, WelcomeScreen } = lib;

  return (
    <div
      className="pz"
      data-testid="pizarra"
      // An equation opens in «Editar ecuación» with a double click or Enter, not in Excalidraw's crop.
      onDoubleClickCapture={(e) => {
        if (selectedRef.current && e.target instanceof HTMLCanvasElement) {
          e.stopPropagation();
          e.preventDefault();
          openEquation();
        }
      }}
      onKeyDownCapture={(e) => {
        const inside = e.target instanceof HTMLElement && (e.target.closest("dialog") || /^(TEXTAREA|INPUT|BUTTON)$/.test(e.target.tagName));
        if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.altKey && selectedRef.current && !equation && !inside) {
          e.stopPropagation();
          e.preventDefault();
          openEquation();
        }
      }}
    >
      <Excalidraw
        initialData={initial}
        excalidrawAPI={(a) => {
          apiRef.current = a;
          setApi(a);
        }}
        onChange={onChange}
        theme={theme}
        langCode="es-ES"
        name={doc.title}
        aiEnabled={false}
        UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, toggleTheme: false, export: false } }}
        renderTopRightUI={() => (
          <div className="pz-tools">
            <button type="button" className="pz-tools__btn pz-tools__btn--main" onClick={openEquation} disabled={!api} title={selectedEquation ? "Cambiar la ecuación elegida" : "Escribir una ecuación (fracciones, raíces, integrales…)"}>
              <span aria-hidden="true">∑</span> {selectedEquation ? "Editar ecuación" : "Ecuación"}
            </button>
            <button type="button" className="pz-tools__btn" onClick={() => void coverNow()} disabled={!api || busy} title="La tarjeta de la pizarra muestra cómo quedó">
              {busy ? "Poniendo…" : "Usar como portada"}
            </button>
          </div>
        )}
      >
        <MainMenu>
          <MainMenu.DefaultItems.SaveAsImage />
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
        <WelcomeScreen>
          <WelcomeScreen.Hints.MenuHint />
          <WelcomeScreen.Hints.ToolbarHint />
          <WelcomeScreen.Hints.HelpHint />
          <WelcomeScreen.Center>
            <WelcomeScreen.Center.Heading>
              Elegí una herramienta de arriba para dibujar, escribir o hacer flechas. Para fórmulas, tocá «Ecuación».
            </WelcomeScreen.Center.Heading>
          </WelcomeScreen.Center>
        </WelcomeScreen>
      </Excalidraw>
      <EquationDialog
        open={!!equation}
        initial={equation?.value ?? null}
        editing={!!equation?.edit}
        color={api?.getAppState().currentItemStrokeColor || "#1e1e1e"}
        onClose={() => setEquation(null)}
        onDone={placeEquation}
      />
    </div>
  );
}
