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
