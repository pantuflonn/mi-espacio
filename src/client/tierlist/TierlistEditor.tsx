"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import type { DocumentDTO } from "@/shared/types";
import {
  MAX_ITEMS,
  MAX_LABEL,
  MAX_NAME,
  MAX_ROWS,
  TIER_COLORS,
  TIERLIST_EXT,
  newId,
  unpackTierlist,
  packTierlist,
  type TierItem,
  type TierlistData,
  type TierSize,
} from "@/shared/tierlist";
import { errorMessage } from "../api";
import { downloadBytes } from "../editor/EditorProvider";
import { getPendingEntry, sync } from "../editor/sync";
import { Menu } from "../components/Menu";
import { PromptModal } from "../components/Modal";
import { useToast } from "../components/Toasts";
import { mimeOf, nameFromFile, renderTierlistPng, shrinkImage } from "./images";

/**
 * The tierlist editor (0.4.3): rows with a label and a color (S, A, B, C, D… all editable), items
 * (a picture with an optional name, or just a name) and «Sin clasificar» below.
 *
 * - Pictures come from «Agregar imágenes», dragged in from the PC, or pasted (Ctrl+V); they are
 *   made small here before they are kept (images.ts).
 * - Items move by dragging, or with the keyboard: click one (or Tab to it), then ↑/↓ change the
 *   row and ←/→ the place; Supr deletes, F2 renames. With one selected, clicking a row moves it there.
 * - Every change is saved a moment later through the same outbox as the text editor (sync.ts):
 *   kept in the browser first, then uploaded; a conflict becomes a copy, never overwrites.
 * - Ctrl+Z / Ctrl+Y undo and redo.
 */

const DRAG_TYPE = "application/x-miiseik-tier";
const TILE: Record<TierSize, number> = { s: 64, m: 88, l: 120 };
const POOL = "pool";
const SAVE_AFTER_MS = 800;

type Zone = string; // a row id, or POOL

function clone(d: TierlistData): TierlistData {
  return { ...d, rows: d.rows.map((r) => ({ ...r, items: [...r.items] })), pool: [...d.pool], items: { ...d.items } };
}

function listOf(d: TierlistData, zone: Zone): string[] | null {
  if (zone === POOL) return d.pool;
  return d.rows.find((r) => r.id === zone)?.items ?? null;
}

function zoneOf(d: TierlistData, id: string): { zone: Zone; index: number } | null {
  for (const r of d.rows) {
    const i = r.items.indexOf(id);
    if (i >= 0) return { zone: r.id, index: i };
  }
  const i = d.pool.indexOf(id);
  return i >= 0 ? { zone: POOL, index: i } : null;
}

/** `id` moved to `zone` at `index` (an index counted with `id` still in its old place). */
function moveItem(d: TierlistData, id: string, zone: Zone, index: number): TierlistData {
  const from = zoneOf(d, id);
  const n = clone(d);
  const target = listOf(n, zone);
  if (!from || !target) return d;
  listOf(n, from.zone)!.splice(from.index, 1);
  let at = Math.max(0, Math.min(index, target.length + 1));
  if (from.zone === zone && from.index < at) at -= 1;
  target.splice(Math.min(at, target.length), 0, id);
  return n;
}

/** Where a drop at (x, y) goes among a zone's tiles. */
function indexAt(zoneEl: HTMLElement, x: number, y: number): number {
  const tiles = [...zoneEl.querySelectorAll<HTMLElement>(":scope > [data-item]")];
  for (let i = 0; i < tiles.length; i++) {
    const r = tiles[i].getBoundingClientRect();
    if (y < r.top) return i;
    if (y <= r.bottom && x < r.left + r.width / 2) return i;
  }
  return tiles.length;
}

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
}

export function TierlistEditor({ doc, flushRef }: { doc: DocumentDTO; flushRef?: { current: (() => Promise<void>) | null } }) {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<TierlistData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [editingRow, setEditingRow] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ zone: Zone; index: number } | null>(null);
  const [adding, setAdding] = useState(0);
  const [textPrompt, setTextPrompt] = useState(false);
  const [busy, setBusy] = useState<"png" | "cover" | null>(null);
  const [, setHistoryTick] = useState(0);

  const dataRef = useRef<TierlistData | null>(null);
  const images = useRef<Record<string, Uint8Array>>({});
  const urlRef = useRef<Record<string, string>>({});
  const past = useRef<TierlistData[]>([]);
  const future = useRef<TierlistData[]>([]);
  const base = useRef(doc.contentVersion);
  const session = useRef(newId());
  const dirty = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const fileInput = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // ---- pictures: object URLs for what the tiles show ----
  const addUrls = useCallback((files: Record<string, Uint8Array>) => {
    const next = { ...urlRef.current };
    for (const [path, bytes] of Object.entries(files)) {
      if (!next[path]) next[path] = URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOf(path) }));
    }
    urlRef.current = next;
    setUrls(next);
  }, []);
  useEffect(
    () => () => {
      for (const u of Object.values(urlRef.current)) URL.revokeObjectURL(u);
      urlRef.current = {};
    },
    [],
  );

  // ---- saving ----
  const saveNow = useCallback(async () => {
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const current = dataRef.current;
    if (!dirty.current || !current) return;
    dirty.current = false;
    const bytes = packTierlist({ data: current, images: images.current });
    const d = docRef.current;
    try {
      await sync.enqueue({
        docId: d.id,
        fileName: `${d.title}.${TIERLIST_EXT}`,
        bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
        baseVersion: base.current,
        editorSession: session.current,
        savedAt: Date.now(),
      });
    } catch (e) {
      dirty.current = true;
      toast.error(`No se pudo guardar la tierlist en este equipo: ${errorMessage(e)}`);
    }
  }, [toast]);

  const commit = useCallback(
    (next: TierlistData) => {
      const prev = dataRef.current;
      if (prev === next) return;
      if (prev) {
        past.current.push(prev);
        if (past.current.length > 100) past.current.shift();
      }
      future.current = [];
      dataRef.current = next;
      setData(next);
      setHistoryTick((t) => t + 1);
      dirty.current = true;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => void saveNow(), SAVE_AFTER_MS);
    },
    [saveNow],
  );
  const update = useCallback(
    (fn: (d: TierlistData) => TierlistData) => {
      const cur = dataRef.current;
      if (cur) commit(fn(cur));
    },
    [commit],
  );

  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev || !dataRef.current) return;
    future.current.push(dataRef.current);
    dataRef.current = prev;
    setData(prev);
    setHistoryTick((t) => t + 1);
    dirty.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saveNow(), SAVE_AFTER_MS);
  }, [saveNow]);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next || !dataRef.current) return;
    past.current.push(dataRef.current);
    dataRef.current = next;
    setData(next);
    setHistoryTick((t) => t + 1);
    dirty.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void saveNow(), SAVE_AFTER_MS);
  }, [saveNow]);

  // ---- open: unsaved work in this browser first, else the saved file ----
  useEffect(() => {
    let alive = true;
    setData(null);
    setError(null);
    (async () => {
      const pending = await getPendingEntry(doc.id).catch(() => undefined);
      let bytes: Uint8Array;
      if (pending) {
        bytes = new Uint8Array(pending.bytes);
        base.current = pending.baseVersion;
      } else {
        const res = await fetch(`/api/documents/${doc.id}/content`, { cache: "no-store", credentials: "same-origin" });
        if (!res.ok) throw new Error(`No se pudo abrir la tierlist (${res.status})`);
        bytes = new Uint8Array(await res.arrayBuffer());
        base.current = doc.contentVersion;
      }
      const file = unpackTierlist(bytes);
      if (!alive) return;
      images.current = file.images;
      addUrls(file.images);
      past.current = [];
      future.current = [];
      dataRef.current = file.data;
      setData(file.data);
    })().catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc.id]);

  // ---- in step with the outbox: newer versions, and a conflict that became a copy ----
  useEffect(() => {
    const onSaved = (docId: string, d: DocumentDTO) => {
      if (docId === docRef.current.id) base.current = Math.max(base.current, d.contentVersion);
    };
    const onConflict = (docId: string, copy: DocumentDTO) => {
      if (docId !== docRef.current.id) return;
      toast.info(`Había una versión más nueva de la tierlist. Para no pisarla, tus cambios quedaron en “${copy.title}”.`);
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
    };
  }, [saveNow]);

  // ---- adding ----
  const addImages = useCallback(
    async (files: File[], zone: Zone = POOL, index?: number) => {
      const cur = dataRef.current;
      if (!cur) return;
      const pictures = files.filter((f) => f.type.startsWith("image/"));
      if (pictures.length === 0) {
        toast.error("Eso no es una imagen. Se aceptan PNG, JPG, WebP, GIF…");
        return;
      }
      const room = MAX_ITEMS - Object.keys(cur.items).length;
      if (room <= 0) {
        toast.error(`Una tierlist tiene hasta ${MAX_ITEMS} elementos.`);
        return;
      }
      setAdding((n) => n + Math.min(room, pictures.length));
      const made: TierItem[] = [];
      const added: Record<string, Uint8Array> = {};
      let failed = 0;
      for (const f of pictures.slice(0, room)) {
        try {
          const { bytes, ext } = await shrinkImage(f);
          const id = newId();
          const path = `images/${id}.${ext}`;
          images.current[path] = bytes;
          added[path] = bytes;
          made.push({ id, name: nameFromFile(f.name), image: path });
        } catch {
          failed++;
        } finally {
          setAdding((n) => Math.max(0, n - 1));
        }
      }
      if (failed) toast.error(failed === 1 ? "Una imagen no se pudo leer." : `${failed} imágenes no se pudieron leer.`);
      if (!made.length) return;
      addUrls(added);
      update((d) => {
        const n = clone(d);
        const target = listOf(n, zone) ?? n.pool;
        for (const it of made) n.items[it.id] = it;
        target.splice(index ?? target.length, 0, ...made.map((m) => m.id));
        return n;
      });
    },
    [addUrls, toast, update],
  );

  const addText = (name: string) => {
    const id = newId();
    update((d) => {
      const n = clone(d);
      n.items[id] = { id, name: name.slice(0, MAX_NAME), image: null };
      n.pool.push(id);
      return n;
    });
  };

  const addRow = (after?: string) => {
    update((d) => {
      if (d.rows.length >= MAX_ROWS) return d;
      const n = clone(d);
      const at = after ? n.rows.findIndex((r) => r.id === after) + 1 : n.rows.length;
      const used = new Set(n.rows.map((r) => r.color));
      const color = TIER_COLORS.find((c) => !used.has(c)) ?? TIER_COLORS[n.rows.length % TIER_COLORS.length];
      n.rows.splice(at, 0, { id: newId(), label: "Nueva", color, items: [] });
      return n;
    });
  };

  const removeItem = (id: string) => {
    update((d) => {
      const at = zoneOf(d, id);
      if (!at) return d;
      const n = clone(d);
      listOf(n, at.zone)!.splice(at.index, 1);
      delete n.items[id];
      return n;
    });
    setSelected((s) => (s === id ? null : s));
  };

  // Paste pictures (Ctrl+V) anywhere in the tierlist.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (isTyping(e.target) || document.querySelector("dialog[open]")) return;
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      e.preventDefault();
      void addImages(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [addImages]);

  // Keyboard: undo/redo, and moving the selected item.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target) || document.querySelector("dialog[open]")) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      if (mod && !e.altKey && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && !e.altKey && k === "y") {
        e.preventDefault();
        redo();
        return;
      }
      const d = dataRef.current;
      if (!d || !selected || mod || e.altKey) return;
      // A focused button or link keeps its own keys (Enter, Space…).
      if (e.target instanceof HTMLElement && e.target.closest("button, a, select, summary")) return;
      const at = zoneOf(d, selected);
      if (!at) return;
      const zones = [...d.rows.map((r) => r.id), POOL];
      const zi = zones.indexOf(at.zone);
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const to = zones[e.key === "ArrowUp" ? Math.max(0, zi - 1) : Math.min(zones.length - 1, zi + 1)];
        if (to !== at.zone) update((x) => moveItem(x, selected, to, Math.min(at.index, (listOf(x, to)?.length ?? 0))));
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const len = listOf(d, at.zone)!.length;
        const to = e.key === "ArrowLeft" ? at.index - 1 : at.index + 2;
        if (to >= 0 && to <= len) update((x) => moveItem(x, selected, at.zone, to));
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        removeItem(selected);
      } else if (e.key === "F2" || e.key === "Enter") {
        e.preventDefault();
        setRenaming(selected);
      } else if (e.key === "Escape") {
        setSelected(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, undo, redo, update]);

  // Keep focus on the tile that moved.
  useEffect(() => {
    if (!selected || renaming) return;
    const el = rootRef.current?.querySelector<HTMLElement>(`[data-item="${selected}"]`);
    if (el && document.activeElement !== el && !isTyping(document.activeElement)) el.focus({ preventScroll: false });
  }, [data, selected, renaming]);

  // ---- drag and drop ----
  const zoneProps = (zone: Zone) => ({
    "data-zone": zone,
    "data-drop-end": drop?.zone === zone && drop.index >= (data ? (listOf(data, zone)?.length ?? 0) : 0) ? "" : undefined,
    onDragOver: (e: DragEvent<HTMLElement>) => {
      const types = [...e.dataTransfer.types];
      const isItem = types.includes(DRAG_TYPE);
      if (!isItem && !types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = isItem ? "move" : "copy";
      const index = indexAt(e.currentTarget, e.clientX, e.clientY);
      setDrop((p) => (p?.zone === zone && p.index === index ? p : { zone, index }));
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop((p) => (p?.zone === zone ? null : p));
    },
    onDrop: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const index = indexAt(e.currentTarget, e.clientX, e.clientY);
      setDrop(null);
      const id = e.dataTransfer.getData(DRAG_TYPE);
      if (id) update((d) => moveItem(d, id, zone, index));
      else if (e.dataTransfer.files.length) void addImages([...e.dataTransfer.files], zone, index);
    },
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      // With an item selected, a click on a row's free space moves it there.
      if (!selected || (e.target as HTMLElement).closest("[data-item]")) return;
      e.stopPropagation();
      update((d) => moveItem(d, selected, zone, listOf(d, zone)?.length ?? 0));
    },
  });

  const exportPng = async () => {
    const d = dataRef.current;
    if (!d) return;
    setBusy("png");
    try {
      const blob = await renderTierlistPng(d, images.current, docRef.current.title);
      downloadBytes(await blob.arrayBuffer(), `${docRef.current.title}.png`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const useAsCover = async () => {
    const d = dataRef.current;
    if (!d) return;
    setBusy("cover");
    try {
      const blob = await renderTierlistPng(d, images.current, docRef.current.title, 600, 800);
      const res = await fetch(`/api/documents/${docRef.current.id}/cover`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: blob, credentials: "same-origin" });
      if (!res.ok) throw new Error(`No se pudo poner la portada (${res.status})`);
      toast.info("Listo: la tarjeta de la tierlist muestra cómo quedó.");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  if (error) {
    return (
      <div className="tl tl--msg">
        <div className="notice notice--error">{error}</div>
      </div>
    );
  }
  if (!data) return <div className="tl tl--msg">Abriendo la tierlist…</div>;

  const tile = TILE[data.size];
  const sel = selected ? data.items[selected] : null;
  // The help line shows only when it helps (0.5.0): an empty tierlist, something picked, pictures
  // coming. It sits in the toolbar's free space, so showing or hiding it never moves the board.
  const empty = Object.keys(data.items).length === 0;
  const hint =
    adding > 0
      ? `Agregando ${adding === 1 ? "una imagen" : `${adding} imágenes`}…`
      : sel
        ? `«${sel.name || "Imagen"}» elegida: tocá una fila para llevarla, o usá las flechas. Supr la quita, F2 la renombra.`
        : empty
          ? "Empezá con «Agregar», o soltá imágenes desde la PC (también con Ctrl+V)."
          : "";
  const renderItem = (id: string, zone: Zone, i: number) => {
    const item = data.items[id];
    if (!item) return null;
    const isSel = selected === id;
    return (
      <div
        key={id}
        className="tl-item"
        data-item={id}
        data-selected={isSel || undefined}
        data-text={!item.image || undefined}
        data-drop-before={drop?.zone === zone && drop.index === i ? "" : undefined}
        role="button"
        tabIndex={0}
        aria-pressed={isSel}
        aria-label={item.name || "Imagen sin nombre"}
        title={item.name || undefined}
        draggable={renaming !== id}
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, id);
          e.dataTransfer.setData("text/plain", item.name);
          e.dataTransfer.effectAllowed = "move";
        }}
        onDragEnd={() => setDrop(null)}
        onClick={(e) => {
          e.stopPropagation();
          setSelected(isSel ? null : id);
        }}
        onDoubleClick={() => setRenaming(id)}
        onKeyDown={(e: ReactKeyboardEvent) => {
          if (e.key === " ") {
            e.preventDefault();
            setSelected(isSel ? null : id);
          }
        }}
      >
        {item.image && urls[item.image] ? <img src={urls[item.image]} alt="" draggable={false} /> : <span className="tl-item__text">{item.name}</span>}
        {renaming === id ? (
          <RenameBox
            value={item.name}
            onDone={(name) => {
              setRenaming(null);
              if (name !== null && name !== item.name) {
                update((d) => {
                  if (!name.trim() && !d.items[id]?.image) return d;
                  const n = clone(d);
                  n.items[id] = { ...n.items[id], name: name.slice(0, MAX_NAME) };
                  return n;
                });
              }
            }}
          />
        ) : (
          data.showNames && item.image && item.name && <span className="tl-item__name">{item.name}</span>
        )}
        <span className="tl-item__tools">
          <button type="button" title="Cambiar el nombre (F2)" aria-label="Cambiar el nombre" onClick={(e) => { e.stopPropagation(); setRenaming(id); }}>
            ✎
          </button>
          <button type="button" title="Quitar (Supr)" aria-label="Quitar" onClick={(e) => { e.stopPropagation(); removeItem(id); }}>
            ×
          </button>
        </span>
      </div>
    );
  };

  return (
    <div
      className="tl"
      ref={rootRef}
      style={{ ["--tl-tile" as string]: `${tile}px` }}
      data-testid="tierlist"
      onDragOver={(e) => {
        if ([...e.dataTransfer.types].includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        void addImages([...e.dataTransfer.files]);
      }}
      onClick={() => setSelected(null)}
    >
      <div className="tl-toolbar" onClick={(e) => e.stopPropagation()}>
        <Menu
          label="Agregar"
          align="left"
          triggerClassName="btn btn--primary btn--small tl-toolbar__add"
          trigger={
            <>
              <span aria-hidden="true">＋</span> Agregar <span className="tl-caret" aria-hidden="true">▾</span>
            </>
          }
          items={[
            { label: "Imágenes…", onSelect: () => fileInput.current?.click() },
            { label: "Texto…", onSelect: () => setTextPrompt(true) },
            { label: "Fila", onSelect: () => addRow(), disabled: data.rows.length >= MAX_ROWS },
          ]}
        />
        <span className="tl-toolbar__history">
          <button type="button" className="btn btn--icon" onClick={undo} disabled={!past.current.length} title="Deshacer (Ctrl+Z)" aria-label="Deshacer">
            ↶
          </button>
          <button type="button" className="btn btn--icon" onClick={redo} disabled={!future.current.length} title="Rehacer (Ctrl+Y)" aria-label="Rehacer">
            ↷
          </button>
        </span>
        <p className="tl-hint" aria-live="polite" title={hint || undefined}>
          {hint}
        </p>
        {busy && (
          <span className="status tl-toolbar__busy" aria-live="polite">
            {busy === "cover" ? "Poniendo la portada…" : "Preparando la imagen…"}
          </span>
        )}
        <Menu
          label="Opciones"
          triggerClassName="btn btn--small"
          trigger={
            <>
              Opciones <span className="tl-caret" aria-hidden="true">▾</span>
            </>
          }
          items={[
            { label: "Tamaño de las imágenes", heading: true },
            ...(["s", "m", "l"] as const).map((size) => ({
              label: size === "s" ? "Chicas" : size === "m" ? "Medianas" : "Grandes",
              checked: data.size === size,
              radio: true,
              keepOpen: true,
              onSelect: () => update((d) => ({ ...d, size })),
            })),
            { label: "Mostrar nombres", checked: data.showNames, keepOpen: true, separatorBefore: true, onSelect: () => update((d) => ({ ...d, showNames: !d.showNames })) },
            { label: "Usar como portada", separatorBefore: true, disabled: !!busy, onSelect: () => void useAsCover() },
            { label: "Descargar imagen", disabled: !!busy, onSelect: () => void exportPng() },
          ]}
        />
        <input
          ref={fileInput}
          type="file"
          accept="image/*"
          multiple
          className="visually-hidden"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            void addImages([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>


      <div className="tl-board" role="list" aria-label="Filas">
        {data.rows.map((row, ri) => (
          <div key={row.id} className="tl-row" role="listitem">
            <button
              type="button"
              className="tl-row__label"
              style={{ background: row.color }}
              aria-expanded={editingRow === row.id}
              title="Cambiar la etiqueta, el color o el lugar de la fila"
              onClick={(e) => {
                e.stopPropagation();
                if (selected) {
                  update((d) => moveItem(d, selected, row.id, row.items.length));
                  return;
                }
                setEditingRow(editingRow === row.id ? null : row.id);
              }}
            >
              <span>{row.label || " "}</span>
            </button>
            <div className="tl-row__items" {...zoneProps(row.id)}>
              {row.items.map((id, i) => renderItem(id, row.id, i))}
            </div>
            {editingRow === row.id && (
              <RowEditor
                label={row.label}
                color={row.color}
                first={ri === 0}
                last={ri === data.rows.length - 1}
                onClose={() => setEditingRow(null)}
                onLabel={(label) => update((d) => ({ ...clone(d), rows: d.rows.map((r) => (r.id === row.id ? { ...r, label: label.slice(0, MAX_LABEL) } : r)) }))}
                onColor={(color) => update((d) => ({ ...clone(d), rows: d.rows.map((r) => (r.id === row.id ? { ...r, color } : r)) }))}
                onMove={(delta) =>
                  update((d) => {
                    const n = clone(d);
                    const i = n.rows.findIndex((r) => r.id === row.id);
                    const j = i + delta;
                    if (j < 0 || j >= n.rows.length) return d;
                    [n.rows[i], n.rows[j]] = [n.rows[j], n.rows[i]];
                    return n;
                  })
                }
                onAddBelow={() => addRow(row.id)}
                onEmpty={() =>
                  update((d) => {
                    const n = clone(d);
                    const r = n.rows.find((x) => x.id === row.id)!;
                    n.pool.push(...r.items);
                    r.items = [];
                    return n;
                  })
                }
                onDelete={() => {
                  setEditingRow(null);
                  update((d) => {
                    const n = clone(d);
                    const r = n.rows.find((x) => x.id === row.id)!;
                    n.pool.push(...r.items);
                    n.rows = n.rows.filter((x) => x.id !== row.id);
                    return n;
                  });
                }}
              />
            )}
          </div>
        ))}
      </div>

      <section className="tl-pool" aria-label="Sin clasificar">
        <h2 className="tl-pool__title">
          Sin clasificar <small>{data.pool.length ? `(${data.pool.length})` : ""}</small>
        </h2>
        <div className="tl-pool__items" {...zoneProps(POOL)}>
          {data.pool.map((id, i) => renderItem(id, POOL, i))}
          {data.pool.length === 0 && <span className="tl-pool__empty">Soltá o pegá imágenes acá, o usá «Agregar» › Imágenes.</span>}
        </div>
      </section>

      <PromptModal open={textPrompt} title="Agregar texto" label="Texto (un nombre, sin imagen)" confirmText="Agregar" onClose={() => setTextPrompt(false)} onConfirm={(v) => addText(v)} />
    </div>
  );
}

/** The name of an item, edited in place: Enter or leaving keeps it, Escape doesn't. */
function RenameBox({ value, onDone }: { value: string; onDone: (name: string | null) => void }) {
  const [v, setV] = useState(value);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      className="tl-item__rename"
      value={v}
      autoFocus
      maxLength={MAX_NAME}
      aria-label="Nombre"
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(v.trim());
        if (e.key === "Escape") finish(null);
      }}
      onBlur={() => finish(v.trim())}
    />
  );
}

/** A row's label, color and place. */
function RowEditor({
  label,
  color,
  first,
  last,
  onClose,
  onLabel,
  onColor,
  onMove,
  onAddBelow,
  onEmpty,
  onDelete,
}: {
  label: string;
  color: string;
  first: boolean;
  last: boolean;
  onClose: () => void;
  onLabel: (label: string) => void;
  onColor: (color: string) => void;
  onMove: (delta: number) => void;
  onAddBelow: () => void;
  onEmpty: () => void;
  onDelete: () => void;
}) {
  const [v, setV] = useState(label);
  const ref = useRef<HTMLDivElement>(null);
  const keep = () => {
    if (v !== label) onLabel(v);
  };
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const box = ref.current;
      if (!box || box.contains(e.target as Node)) return;
      keep();
      // Its own label closes it on click (the label toggles it).
      if (box.parentElement?.querySelector(".tl-row__label")?.contains(e.target as Node)) return;
      onClose();
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  });
  return (
    <div className="tl-rowedit" ref={ref} onClick={(e) => e.stopPropagation()} role="group" aria-label="Editar la fila">
      <label className="tl-rowedit__label">
        Etiqueta
        <input
          value={v}
          autoFocus
          maxLength={MAX_LABEL}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setV(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              keep();
              onClose();
            }
            if (e.key === "Escape") onClose();
          }}
        />
      </label>
      <div className="tl-rowedit__colors" role="radiogroup" aria-label="Color">
        {TIER_COLORS.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={c === color} aria-label={c} style={{ background: c }} onClick={() => onColor(c)} />
        ))}
      </div>
      <div className="tl-rowedit__actions">
        <button type="button" className="btn btn--small" onClick={() => onMove(-1)} disabled={first}>Subir</button>
        <button type="button" className="btn btn--small" onClick={() => onMove(1)} disabled={last}>Bajar</button>
        <button type="button" className="btn btn--small" onClick={onAddBelow}>Agregar fila abajo</button>
        <button type="button" className="btn btn--small" onClick={onEmpty}>Vaciar</button>
        <button type="button" className="btn btn--small btn--danger" onClick={onDelete}>Borrar fila</button>
        <button
          type="button"
          className="btn btn--small btn--primary"
          onClick={() => {
            keep();
            onClose();
          }}
        >
          Listo
        </button>
      </div>
    </div>
  );
}
