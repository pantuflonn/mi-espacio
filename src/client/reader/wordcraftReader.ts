"use client";

import type { CommentAnchor, StoryPos } from "@/shared/types";
import { systemFontLoader } from "../editor/systemFonts";

/**
 * The reading view's WordCraft: the official build (public/wordcraft-lector, scripts/install-reader.mjs)
 * in its own same-origin <iframe> with `?host=parent`, driven through its page command API,
 * `window.wordcraft` (WordCraft 0.18+: `execute(command, params)`, `request(method, params)`).
 * It is a different program from the editor (public/wordcraft, patched, in the page itself), so
 * updating one never touches the other, and it is unloaded with the iframe when reading ends.
 *
 * What it does with the document, all in WordCraft's own memory (nothing is ever saved):
 * - removes the owner's own comments from the file (working notes, private);
 * - adds the app's comments as WordCraft comments on their fragments, so the page marks them;
 * - Focus mode: no ribbon, tabs, bars or rulers, only the pages (print layout: margins, page
 *   breaks, headers and footers, pictures and tables as in the file); spelling marks off;
 * - Restrict Editing › «comments only», with a random password nobody knows: the engine itself
 *   refuses every change but comments. The page also throws away any file WordCraft hands over,
 *   and the server has no way to write the document from here.
 */

interface PageApi {
  execute(command: string, params?: Record<string, unknown>): Promise<unknown>;
  request(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface ReaderComment {
  id: string;
  anchor: CommentAnchor | null;
  body: string;
  authorName: string;
}

interface NativeComment {
  id: number;
  author: string;
  text: string;
  parent: number | null;
  anchor: StoryPos | null;
}

/** The text a fragment covered, compared loosely (spaces, case). */
function same(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return n(a) === n(b);
}

function randomPassword(): string {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class WordCraftReader {
  /** WordCraft's comment id → the app's comment id. */
  private native = new Map<number, string>();
  private readyPromise: Promise<void>;
  private settleReady!: (error?: string) => void;
  private listener: (ev: MessageEvent) => void;
  private prepared = false;
  private checking = false;
  /** The page is changing WordCraft's comments itself: the watch waits. */
  private busy = 0;
  private watch: ReturnType<typeof setTimeout> | null = null;
  private stopKeys: (() => void) | null = null;
  /** Files WordCraft handed over (Ctrl+S, export…): thrown away; counted for the tests. */
  discardedSaves = 0;
  /** A comment started with WordCraft's own command (Ctrl+Alt+M, the context menu): its fragment. */
  onNativeComment: ((anchor: CommentAnchor | null) => void) | null = null;
  /** This reader's WordCraft gets the fonts of this PC its document asks for (local version). */
  private fonts = systemFontLoader(() => {
    const w = (this.iframe.contentWindow as (Window & { wordcraft?: PageApi }) | null)?.wordcraft;
    return w && typeof w.execute === "function" ? w : null;
  });

  constructor(private readonly iframe: HTMLIFrameElement) {
    this.readyPromise = new Promise((resolve, reject) => {
      this.settleReady = (error) => (error ? reject(new Error(error)) : resolve());
    });
    this.listener = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || ev.source !== this.iframe.contentWindow) return;
      const data = ev.data as { type?: string; error?: string; dirty?: boolean } | null;
      switch (data?.type) {
        case "wordcraft:ready":
          this.settleReady();
          break;
        case "wordcraft:failed":
          this.settleReady(String(data.error ?? "WordCraft no pudo iniciar"));
          break;
        case "wordcraft:save":
          this.discardedSaves++;
          break;
      }
    };
    window.addEventListener("message", this.listener);
  }

  dispose() {
    window.removeEventListener("message", this.listener);
    if (this.watch) clearTimeout(this.watch);
    this.watch = null;
    this.stopKeys?.();
    this.stopKeys = null;
    this.prepared = false;
  }

  /** Runs `fn` while the watch for WordCraft's own comments waits. */
  private async quietly<T>(fn: () => Promise<T>): Promise<T> {
    this.busy++;
    try {
      return await fn();
    } finally {
      this.busy--;
    }
  }

  private api(): PageApi {
    const w = (this.iframe.contentWindow as (Window & { wordcraft?: PageApi }) | null)?.wordcraft;
    if (!w || typeof w.execute !== "function") throw new Error("Esta versión de WordCraft no tiene la API de página (hace falta 0.18 o más nueva: npm run wordcraft:lector)");
    return w;
  }

  private run(command: string, params: Record<string, unknown> = {}): Promise<unknown> {
    return this.api().execute(command, params);
  }

  /** Opens the document read-only, with the app's comments on their fragments. Returns the comments whose fragment is no longer in the text. */
  async open(opts: { name: string; bytes: ArrayBuffer; readerName: string; theme: string; comments: ReaderComment[] }): Promise<{ unplaced: Set<string> }> {
    await Promise.race([this.readyPromise, sleep(120_000).then(() => Promise.reject(new Error("WordCraft no terminó de cargar")))]);
    this.api();
    this.blockContextMenu();
    this.blockLeavingFocus();
    await this.fonts.preload();
    const before = await this.activeDocument();
    this.iframe.contentWindow?.postMessage({ type: "wordcraft:open", name: opts.name, bytes: opts.bytes }, window.location.origin, [opts.bytes]);
    await this.waitOpened(before);

    // The owner's own comments in the file are working notes: not shown to readers.
    await this.run("review.deleteComment", { all: true }).catch(() => undefined);
    const unplaced = new Set<string>();
    for (const c of opts.comments) {
      if (!c.anchor) continue;
      const placed = await this.placeComment(c).catch(() => false);
      if (!placed) unplaced.add(c.id);
    }
    await this.run("file.setAuthor", { name: opts.readerName }).catch(() => undefined);
    await this.run("caret.docStart").catch(() => undefined);
    await this.run("review.proofing", { value: false }).catch(() => undefined);
    await this.run("ui.theme", { value: opts.theme }).catch(() => undefined);
    await this.run("view.focus", { value: true });
    const state = (await this.run("review.restrict", { mode: "comments", password: randomPassword() })) as { protection?: string };
    if (state?.protection !== "comments") throw new Error("No se pudo proteger el documento para lectura");
    // WordCraft 0.19+ shows "Get the Missing Fonts" over a document whose fonts aren't installed:
    // in the reading view that box would cover the text and keep the keyboard. Nobody opened
    // another one here, so it is closed.
    await this.run("ui.closeDialog").catch(() => undefined);
    this.prepared = true;
    this.watchKeys();
    // The document's other fonts that this PC has (Calibri, Arial…), so it reads as its owner wrote it.
    void this.fonts.load();
    return { unplaced };
  }

  /**
   * No right-click menu in the reading view: WordCraft's offers editing (greyed out by the
   * protection, but still editing). The iframe is the app's own page (same site), so its pointer
   * events are stopped before WordCraft sees them.
   */
  private blockContextMenu() {
    const win = this.iframe.contentWindow;
    if (!win) return;
    const stop = (e: Event) => {
      if ((e as MouseEvent).button === 2 || e.type === "contextmenu") {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "contextmenu"]) win.addEventListener(type, stop, true);
  }

  /**
   * Esc in WordCraft's Focus mode first drops the selection and then leaves Focus: the ribbon,
   * the tabs and the bars came back over the document, offering edits the protection refuses
   * anyway (14-dic). In the reading view Esc never reaches WordCraft: the document stays in Focus.
   */
  private blockLeavingFocus() {
    const win = this.iframe.contentWindow;
    if (!win) return;
    const stop = (e: Event) => {
      if ((e as KeyboardEvent).key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    for (const type of ["keydown", "keyup", "keypress"]) win.addEventListener(type, stop, true);
  }

  /**
   * WordCraft's own comments (Ctrl+Alt+M) are looked for a moment after a key is let go, not on a
   * timer: every command WordCraft runs takes the page back to the caret, and the caret stays at
   * the start while someone scrolls with the mouse, so a check every 1.5 s threw the reader back to
   * the first page (2-dic). With the right-click menu and the ribbon out of reach, the keyboard is
   * the only way to start one.
   */
  private watchKeys() {
    const win = this.iframe.contentWindow;
    if (!win) return;
    const onKey = () => {
      if (this.watch) clearTimeout(this.watch);
      this.watch = setTimeout(() => {
        this.watch = null;
        void this.checkNativeComments();
      }, 400);
    };
    win.addEventListener("keyup", onKey, true);
    this.stopKeys = () => {
      try {
        win.removeEventListener("keyup", onKey, true);
      } catch {
        /* the iframe is gone */
      }
    };
  }

  /** The active document's id, title and path (to know when the one sent has opened). */
  private async activeDocument(): Promise<string> {
    const ui = (await this.api().request("ui.inspect", {}).catch(() => null)) as { documents?: { id: number; title?: string; path?: string; active?: boolean }[] } | null;
    const d = ui?.documents?.find((x) => x.active);
    return d ? `${d.id}|${d.title ?? ""}|${d.path ?? ""}` : "";
  }

  private async waitOpened(before: string) {
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await sleep(120);
      const now = await this.activeDocument();
      if (now && now !== before) {
        await sleep(150);
        return;
      }
    }
    throw new Error("WordCraft no pudo abrir el documento");
  }

  /** Selects the comment's fragment (or finds its text again if the document changed) and adds it as a WordCraft comment. */
  private async placeComment(c: ReaderComment): Promise<boolean> {
    const a = c.anchor!;
    let found = false;
    try {
      await this.run("select.range", { anchor: a.start, focus: a.end });
      found = same((await this.selection())?.quote ?? "", a.quote);
    } catch {
      found = false;
    }
    if (!found) {
      try {
        await this.run("caret.docStart");
        await this.run("select.text", { text: a.quote });
        found = same((await this.selection())?.quote ?? "", a.quote);
      } catch {
        found = false;
      }
    }
    if (!found) return false;
    await this.run("file.setAuthor", { name: c.authorName }).catch(() => undefined);
    const r = (await this.run("review.newComment", { text: c.body })) as { id?: number };
    if (typeof r?.id === "number") this.native.set(r.id, c.id);
    return true;
  }

  /** What the reader has selected in the document, as a fragment for a comment (null: nothing selected). */
  async selection(): Promise<CommentAnchor | null> {
    const s = (await this.run("document.selection")) as { anchor?: StoryPos; focus?: StoryPos; text?: string };
    const text = (s?.text ?? "").replace(/\s+/g, " ").trim();
    if (!s?.anchor || !s.focus || !text) return null;
    // Document order: the end that comes first is the start.
    const before = (x: StoryPos, y: StoryPos) => {
      for (let i = 0; i < Math.max(x.path.length, y.path.length); i++) {
        const d = (x.path[i] ?? -1) - (y.path[i] ?? -1);
        if (d !== 0) return d < 0;
      }
      return x.off <= y.off;
    };
    const [start, end] = before(s.anchor, s.focus) ? [s.anchor, s.focus] : [s.focus, s.anchor];
    return { start, end, quote: text.slice(0, 300) };
  }

  /** Marks a comment just written in the panel on its fragment. */
  async addComment(id: string, anchor: CommentAnchor, body: string) {
    if (!this.prepared) return;
    await this.quietly(async () => {
      try {
        await this.run("select.range", { anchor: anchor.start, focus: anchor.end });
        const r = (await this.run("review.newComment", { text: body })) as { id?: number };
        if (typeof r?.id === "number") this.native.set(r.id, id);
        await this.run("select.collapse", { end: true }).catch(() => undefined);
      } catch {
        /* the mark is a help; the comment is saved anyway */
      }
    });
  }

  /** Removes the mark of a deleted comment. */
  async removeComment(id: string) {
    await this.quietly(async () => {
      for (const [nativeId, appId] of [...this.native]) {
        if (appId !== id) continue;
        await this.run("review.deleteComment", { id: nativeId }).catch(() => undefined);
        this.native.delete(nativeId);
      }
    });
  }

  /** Shows a comment's fragment: selects it, which scrolls the page to it. */
  async reveal(anchor: CommentAnchor) {
    await this.run("select.range", { anchor: anchor.start, focus: anchor.end }).catch(() => undefined);
    this.iframe.focus();
  }

  /**
   * A comment the reader started with WordCraft's own command: in Focus mode its comment box
   * isn't shown, so it is removed there and the panel takes over with the same fragment (one place
   * for comments: the app's).
   */
  private async checkNativeComments() {
    if (this.checking || this.busy > 0 || !this.prepared) return;
    this.checking = true;
    try {
      const list = (await this.run("review.comments")) as NativeComment[];
      if (this.busy > 0) return;
      const strays = (Array.isArray(list) ? list : []).filter((c) => !this.native.has(c.id));
      if (!strays.length) return;
      const anchor = await this.selection().catch(() => null);
      await this.quietly(async () => {
        for (const c of strays) await this.run("review.deleteComment", { id: c.id }).catch(() => undefined);
      });
      this.onNativeComment?.(anchor);
    } catch {
      /* nothing to do */
    } finally {
      this.checking = false;
    }
  }
}

/**
 * WordCraft keeps its preferences in this browser (localStorage `wordcraft.ui`), shared by the
 * editor and the reader (same site). The reader must not leave its settings (Focus, theme…) or
 * a different format for the editor: they are put back as they were when reading ends.
 */
export function keepEditorPreferences(): () => void {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem("wordcraft.ui");
    // The reader starts without the mini toolbar (the formatting bar WordCraft shows over a
    // selection): it reads this when it starts, a moment after the iframe is created.
    let prefs: Record<string, unknown> = {};
    try {
      const parsed = saved ? JSON.parse(saved) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) prefs = parsed as Record<string, unknown>;
    } catch {
      prefs = {};
    }
    localStorage.setItem("wordcraft.ui", JSON.stringify({ ...prefs, miniToolbar: false }));
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      if (saved === null) localStorage.removeItem("wordcraft.ui");
      else localStorage.setItem("wordcraft.ui", saved);
    } catch {
      /* storage blocked */
    }
  };
}
