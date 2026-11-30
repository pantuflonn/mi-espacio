/**
 * The fonts of this PC for WordCraft. In the browser WordCraft only has the fonts it bundles
 * (Source Sans, Source Serif, Inter), so a document set in Aptos (Word's default), Calibri or Arial
 * shows a red warning in the font box and is drawn in another font; since 0.19.1 it also opens a
 * "Get the Missing Fonts" box that keeps the keyboard until it is closed. So:
 * - before the first document opens, the fonts every document asks for unless it says otherwise
 *   (Aptos and Aptos Display, WordCraft's defaults) are installed when this PC has them;
 * - after a document opens and after each save, WordCraft is asked which fonts the document is
 *   missing (`font.missing`, page API) and the ones this PC has are installed (`/api/fonts` →
 *   `font.add`).
 * Only in the local version: elsewhere `/api/fonts` answers 404 and the loader stops for the visit.
 */

/** WordCraft's page API (`window.wordcraft`, 0.18 or newer). */
export interface WordcraftPageApi {
  execute(command: string, params?: Record<string, unknown>): Promise<unknown>;
}

/** WordCraft's body and heading fonts when a document doesn't name its own (crates/doc styles.rs). */
export const DEFAULT_FONTS = ["Aptos", "Aptos Display"];

type Missing = { missing?: { font?: unknown }[] };

/** A family that wasn't on this PC is looked up again after this long (it may have been installed). */
const RETRY_MS = 2 * 60_000;
/** Most families looked up per round. */
const MAX_FAMILIES = 8;
/** The first document waits at most this long for the default fonts. */
const PRELOAD_WAIT_MS = 4000;

function missingList(reply: unknown): string[] {
  const r = reply as (Missing & { result?: Missing }) | null;
  const list = r?.missing ?? r?.result?.missing ?? [];
  const names = list.map((m) => (typeof m?.font === "string" ? m.font.split(";")[0]!.trim() : "")).filter(Boolean);
  return [...new Set(names)];
}

export interface SystemFontLoader {
  /** Installs the fonts the open document is missing that this PC has. Calls while it runs are folded into one more round. */
  load(): Promise<void>;
  /** Installs these families if this PC has them; resolves after them or after a few seconds, whichever is first. */
  preload(families?: string[]): Promise<void>;
}

/** A loader for one WordCraft (the editor, or one reader). */
export function systemFontLoader(getApi: () => WordcraftPageApi | null): SystemFontLoader {
  const asked = new Map<string, number>();
  let off = false;
  let running: Promise<void> | null = null;
  let again = false;

  /** Looks `family` up on this PC and installs what it finds. */
  async function install(family: string) {
    asked.set(family.toLowerCase(), Date.now());
    const res = await fetch(`/api/fonts?family=${encodeURIComponent(family)}`, { credentials: "same-origin", cache: "no-store" }).catch(() => null);
    if (!res) return;
    if (res.status === 404 || res.status === 401) {
      off = true;
      return;
    }
    if (!res.ok) return;
    const body = (await res.json().catch(() => null)) as { files?: { name?: unknown; data?: unknown }[] } | null;
    for (const f of body?.files ?? []) {
      if (typeof f.name !== "string" || typeof f.data !== "string") continue;
      const api = getApi();
      if (!api || off) return;
      await api.execute("font.add", { data: f.data, name: f.name }).catch(() => undefined);
    }
  }

  async function round() {
    const api = getApi();
    if (!api || off) return;
    const now = Date.now();
    const families = missingList(await api.execute("font.missing", {}).catch(() => null))
      .filter((f) => {
        const at = asked.get(f.toLowerCase());
        return at === undefined || now - at > RETRY_MS;
      })
      .slice(0, MAX_FAMILIES);
    for (const family of families) {
      if (off) return;
      await install(family);
    }
  }

  function load() {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await round();
        } while (again);
      } catch {
        // Fonts are a nicety: the document still shows, in WordCraft's substitute.
      } finally {
        running = null;
      }
    })();
    return running;
  }

  let preloading: Promise<void> | null = null;
  function preload(families: string[] = DEFAULT_FONTS) {
    preloading ??= (async () => {
      for (const family of families) {
        if (off || !getApi()) return;
        await install(family).catch(() => undefined);
      }
    })();
    return Promise.race([preloading, new Promise<void>((r) => setTimeout(r, PRELOAD_WAIT_MS))]);
  }

  return { load, preload };
}
