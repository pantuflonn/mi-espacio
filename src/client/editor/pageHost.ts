"use client";

/**
 * WordCraft in the app's own document: its Page Host Mode (since WordCraft v0.16.0, `data-host="page"`;
 * the installed build is in public/wordcraft/build.json). Since v0.18 WordCraft also puts its command
 * API on the page as `window.wordcraft`; the editor doesn't use it.
 *
 * The app loads WordCraft's wasm-bindgen module itself and gives it a canvas with the id WordCraft
 * looks for (`wordcraft_canvas`) and `data-host="page"`. The two sides then talk with DOM
 * `CustomEvent`s on that canvas, with the same names and fields as the iframe messages:
 *   WordCraft → app: wordcraft:ready, wordcraft:save, wordcraft:dirty, wordcraft:failed,
 *                    wordcraft:autosave (patched build)
 *   app → WordCraft: wordcraft:open, wordcraft:flush (patched build)
 * Settings that the iframe got from its URL go on the canvas: `data-autosave`, `data-author`.
 *
 * One WordCraft runs for the whole visit (a wasm module can't be unloaded): its canvas lives in a
 * container outside React, placed over the editor area of the document page and hidden elsewhere.
 * The patched build closes the previous document when the next one is opened.
 *
 * Two things around the keyboard are handled here, before WordCraft sees the events:
 * - Ctrl+V pasted twice (WordCraft #4523, still open upstream): the web build takes the key press
 *   as its Paste shortcut, which pastes WordCraft's own last copy, and then the browser's `paste`
 *   event pastes the clipboard. Only one of the two goes through: while the clipboard still holds
 *   what WordCraft copied (nothing was copied since, here or in another window), the key press
 *   (WordCraft's copy keeps its bold, lists…) and the event is dropped; otherwise the key press is
 *   held back and the event brings the clipboard (text or a picture from another program).
 * - When the person last typed or clicked in the editor (`lastInput`): the app doesn't ask for a
 *   save while they're typing (a save serializes the whole document and stops the editor a moment).
 */

export type HostMessage = { type: string; [key: string]: unknown };
type Listener = (message: HostMessage) => void;

const EVENTS = ["wordcraft:ready", "wordcraft:save", "wordcraft:dirty", "wordcraft:failed", "wordcraft:autosave"] as const;

export type PageHostState = "idle" | "loading" | "ready" | "failed";

class PageHost {
  state: PageHostState = "idle";
  error: string | null = null;
  /** null until known: whether this build saves by itself (`wordcraft:autosave`). */
  autosave: boolean | null = null;
  private container: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private listeners = new Set<Listener>();
  private starting: Promise<void> | null = null;
  /** `performance.now()` of the last key, click or wheel in the editor (0: none yet). */
  lastInput = 0;
  /** `performance.now()` of the last paste into the editor (0: none yet). */
  lastPaste = 0;

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(message: HostMessage) {
    if (message.type === "wordcraft:ready") {
      this.state = "ready";
      // A build that saves by itself says so right after ready; without that, it doesn't.
      setTimeout(() => {
        if (this.autosave === null) {
          this.autosave = false;
          this.listeners.forEach((l) => l({ type: "wordcraft:autosave-unknown" }));
        }
      }, 2000);
    }
    if (message.type === "wordcraft:autosave") this.autosave = true;
    if (message.type === "wordcraft:failed") {
      this.state = "failed";
      this.error = String(message.error ?? "error desconocido");
    }
    this.listeners.forEach((l) => l(message));
  }

  /** Starts WordCraft once; later calls return the same start. */
  start(opts: { author: string; autosaveMs: number }): Promise<void> {
    if (this.starting) return this.starting;
    this.state = "loading";
    this.starting = (async () => {
      const container = document.createElement("div");
      container.className = "editor-host";
      container.setAttribute("aria-hidden", "true");
      const canvas = document.createElement("canvas");
      canvas.id = "wordcraft_canvas";
      canvas.dataset.host = "page";
      canvas.dataset.autosave = String(opts.autosaveMs);
      canvas.dataset.author = opts.author;
      canvas.setAttribute("aria-label", "Editor de documentos WordCraft");
      container.appendChild(canvas);
      document.body.appendChild(container);
      this.container = container;
      this.canvas = canvas;
      this.place(null);
      // Before WordCraft's own listeners, so these run first.
      this.watchKeyboard();
      // Listeners before init: WordCraft announces itself while init is still running.
      for (const type of EVENTS) {
        canvas.addEventListener(type, (event) => {
          const detail = (event as CustomEvent).detail;
          this.emit({ ...(detail && typeof detail === "object" ? detail : {}), type });
        });
      }
      try {
        const { js, wasm } = await findBuild();
        const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ js)) as { default: (o: { module_or_path: string }) => Promise<unknown> };
        await mod.default({ module_or_path: wasm });
      } catch (e) {
        this.emit({ type: "wordcraft:failed", error: e instanceof Error ? e.message : String(e) });
      }
    })();
    return this.starting;
  }

  send(type: string, detail: Record<string, unknown> = {}) {
    this.canvas?.dispatchEvent(new CustomEvent(type, { detail }));
  }

  /** Puts the editor over `rect`, or hides it (keeping it running) when `rect` is null. */
  place(rect: DOMRect | null) {
    const c = this.container;
    if (!c) return;
    if (rect && rect.width > 0 && rect.height > 0) {
      Object.assign(c.style, { top: `${rect.top}px`, left: `${rect.left}px`, width: `${rect.width}px`, height: `${rect.height}px`, visibility: "visible", pointerEvents: "auto" });
      c.removeAttribute("aria-hidden");
    } else {
      // Keep the last size: resizing the canvas makes WordCraft lay out again for nothing.
      Object.assign(c.style, { visibility: "hidden", pointerEvents: "none" });
      c.setAttribute("aria-hidden", "true");
      if (this.canvas && document.activeElement === this.canvas) this.canvas.blur();
      const agent = document.activeElement;
      if (agent instanceof HTMLElement && c.contains(agent)) agent.blur();
    }
  }

  focus() {
    this.canvas?.focus();
  }

  /** Whether this event is meant for the editor: it's on screen and the event is in it (or on the page's body). */
  private inEditor(target: EventTarget | null): boolean {
    const c = this.container;
    if (!c || c.style.visibility !== "visible") return false;
    return target instanceof Node && (c.contains(target) || target === document.body || target === document.documentElement);
  }

  private watchKeyboard() {
    const note = (e: Event) => {
      if (this.inEditor(e.target)) this.lastInput = performance.now();
    };
    for (const type of ["keydown", "pointerdown", "wheel"]) window.addEventListener(type, note, { capture: true, passive: true });

    // Whether the clipboard still holds what WordCraft last copied (it writes with
    // navigator.clipboard.writeText). Anything copied since, here or in another window, ends it.
    let ownCopy = false;
    try {
      const proto = Clipboard.prototype;
      const write = proto.writeText;
      const host = this;
      proto.writeText = function (this: Clipboard, text: string) {
        if (host.inEditor(document.activeElement)) {
          // WordCraft runs Copy twice per Ctrl+C/Ctrl+X (the key and the event); a Cut's second
          // run has nothing selected and mustn't empty the clipboard.
          if (text === "") return Promise.resolve();
          ownCopy = true;
        } else {
          // The app copying something else (a link…).
          ownCopy = false;
        }
        return write.call(this, text);
      };
    } catch {
      /* no Clipboard API: every Ctrl+V goes through the browser's event */
    }
    const lost = () => {
      ownCopy = false;
    };
    window.addEventListener("blur", lost);
    for (const type of ["copy", "cut"]) {
      window.addEventListener(type, (e) => {
        if (!this.inEditor(e.target)) lost();
      }, true);
    }

    let keyPasted = 0;
    window.addEventListener(
      "keydown",
      (e) => {
        if (!isPasteShortcut(e) || !this.inEditor(e.target)) return;
        if (ownCopy) {
          // WordCraft pastes its own copy from the key; the browser's event that follows is dropped.
          keyPasted = performance.now();
          return;
        }
        // WordCraft doesn't see this press (it would paste its stale copy); the browser still
        // fires `paste` with the clipboard (no preventDefault).
        e.stopImmediatePropagation();
      },
      true,
    );
    window.addEventListener(
      "paste",
      (e) => {
        if (!this.inEditor(e.target)) return;
        this.lastPaste = performance.now();
        if (!keyPasted || performance.now() - keyPasted > 1000) return;
        keyPasted = 0;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true,
    );
  }
}

/** Ctrl+V (Cmd+V on a Mac), without Shift or Alt (those are WordCraft's own paste options). */
function isPasteShortcut(e: KeyboardEvent): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return false;
  const key = e.key.length === 1 ? e.key.toLowerCase() : "";
  return key ? key === "v" : e.code === "KeyV";
}

/** The hashed file names of the installed WordCraft build, read from its index.html. */
async function findBuild(): Promise<{ js: string; wasm: string }> {
  const res = await fetch("/wordcraft/index.html", { cache: "no-cache" });
  if (!res.ok) throw new Error(`No se encontró el editor en /wordcraft/ (${res.status}). Instalalo: ver wordcraft/README.md`);
  const html = await res.text();
  const js = /(wordcraft-web-[0-9a-f]+\.js)/.exec(html)?.[1];
  const wasm = /(wordcraft-web-[0-9a-f]+_bg\.wasm)/.exec(html)?.[1];
  if (!js || !wasm) throw new Error("El index.html del editor no nombra sus archivos (wordcraft-web-*.js / *_bg.wasm)");
  return { js: `/wordcraft/${js}`, wasm: `/wordcraft/${wasm}` };
}

let instance: PageHost | null = null;

/** The one WordCraft of this visit. */
export function pageHost(): PageHost {
  const g = globalThis as unknown as { __miEspacioPageHost?: PageHost };
  instance ??= g.__miEspacioPageHost ?? new PageHost();
  g.__miEspacioPageHost = instance;
  return instance;
}

/**
 * WordCraft keeps its own theme in localStorage (`wordcraft.ui`, field `theme`). Before it starts,
 * the app's theme is written there, so the editor opens in the same light or dark mode.
 */
export function syncEditorTheme(theme: "light" | "dark" | "system") {
  try {
    const raw = localStorage.getItem("wordcraft.ui");
    const prefs = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    if (prefs.theme === theme) return;
    prefs.theme = theme;
    localStorage.setItem("wordcraft.ui", JSON.stringify(prefs));
  } catch {
    /* storage blocked: the editor keeps its own theme */
  }
}
