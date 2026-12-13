"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { DocumentDTO, SortMode } from "@/shared/types";
import { api, errorMessage } from "../api";
import { DocCard, FolderCard } from "../components/Cards";
import { PromptModal } from "../components/Modal";
import { useToast } from "../components/Toasts";
import { useCoverPicker } from "../components/useCoverPicker";
import { useSortable } from "../components/useSortable";
import { useWorkspace } from "../components/Workspace";
import { COVER_EVENT } from "../pizarra/events";
import { RecoveryNotice } from "./RecoveryNotice";

/**
 * Keeps `--row-cols` on a `.grid--row` equal to the number of columns the normal grid would show
 * at its current width (same rule as `repeat(auto-fill, minmax(--card-min, 1fr))`), so the cards
 * in the row are exactly as big as in the grid. `--max-cols` (9 on Home, see `.page--wide`) is the
 * most it shows: past that the cards grow instead of adding a column, like the grid.
 */
function useRowColumns(row: HTMLDivElement | null) {
  useEffect(() => {
    if (!row) return;
    const measure = () => {
      const css = getComputedStyle(row);
      const min = parseFloat(css.getPropertyValue("--card-min")) || 150;
      const gap = parseFloat(css.getPropertyValue("--grid-gap")) || 16;
      const max = parseFloat(css.getPropertyValue("--max-cols")) || Infinity;
      const width = row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
      const cols = Math.max(1, Math.min(max, Math.floor((width + gap) / (min + gap))));
      if (row.style.getPropertyValue("--row-cols") !== String(cols)) row.style.setProperty("--row-cols", String(cols));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, [row]);
}

/** How many columns a `.grid` shows right now (null until it is on screen). */
function useGridColumns(grid: HTMLDivElement | null) {
  const [cols, setCols] = useState<number | null>(null);
  useEffect(() => {
    if (!grid) return;
    const measure = () => setCols(getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean).length || null);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    return () => ro.disconnect();
  }, [grid]);
  return cols;
}

/**
 * «Recientes»: a full first row and, below it, 4 more. Its cards are a little smaller than the
 * folders' (0.3.8: up to 10 per row instead of 9, `.grid--recent` in globals.css), so there are
 * up to 14. RECENT_FETCH follows that most: if --max-cols of `.grid--recent` changes, change
 * RECENT_MAX_COLS too, or the first row would come up short.
 */
const RECENT_MAX_COLS = 10;
const RECENT_FETCH = RECENT_MAX_COLS + 4;
const recentCount = (cols: number | null) => Math.min(RECENT_FETCH, Math.max(12, (cols ?? 8) + 4));

/** Home: "Carpetas" (cards with covers) and, below, "Recientes" (references to the original documents). */
export function HomeView() {
  const { folders, folderSort, foldersError, reloadFolders, setFolders } = useWorkspace();
  const toast = useToast();
  const [recent, setRecent] = useState<DocumentDTO[] | null>(null);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  useRowColumns(row);
  const [recentGrid, setRecentGrid] = useState<HTMLDivElement | null>(null);
  const recentCols = useGridColumns(recentGrid);
  /** A folder just created: the row scrolls to it (it may land past the right edge). */
  const showFolder = useRef<string | null>(null);
  useEffect(() => {
    const id = showFolder.current;
    if (!id || !row || !folders) return;
    const i = folders.findIndex((f) => f.id === id);
    if (i < 0) return;
    showFolder.current = null;
    (row.children[i] as HTMLElement | undefined)?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }, [folders, row]);

  const loadRecent = useCallback(async () => {
    try {
      setRecent((await api<{ documents: DocumentDTO[] }>(`/api/recent?limit=${RECENT_FETCH}`)).documents);
      setRecentError(null);
    } catch (e) {
      setRecentError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void loadRecent();
  }, [loadRecent]);

  const refresh = useCallback(() => {
    void reloadFolders();
    void loadRecent();
  }, [reloadFolders, loadRecent]);
  const cover = useCoverPicker(refresh);
  useEffect(() => {
    const onCover = () => void loadRecent();
    window.addEventListener(COVER_EVENT, onCover);
    return () => window.removeEventListener(COVER_EVENT, onCover);
  }, [loadRecent]);

  const ids = (folders ?? []).map((f) => f.id);
  const reorder = useCallback(
    async (next: string[]) => {
      if (!folders) return;
      const byId = new Map(folders.map((f) => [f.id, f]));
      setFolders(next.map((id) => byId.get(id)!).filter(Boolean));
      try {
        await api("/api/folders/reorder", { method: "POST", json: { ids: next } });
      } catch (e) {
        toast.error(`No se pudo guardar el orden: ${errorMessage(e)}`);
        void reloadFolders();
      }
    },
    [folders, setFolders, toast, reloadFolders],
  );
  const sortable = useSortable(ids, folderSort === "manual", reorder);

  return (
    <div className="page page--wide">
      <RecoveryNotice />
      <section className="section" aria-labelledby="carpetas">
        <div className="section__head">
          <h1 id="carpetas">Carpetas</h1>
          <div className="section__tools">
            <label>
              <span className="visually-hidden">Ordenar carpetas</span>
              <select value={folderSort} onChange={(e) => void reloadFolders(e.target.value as SortMode)} aria-label="Ordenar carpetas">
                <option value="manual">Orden propio (arrastrar)</option>
                <option value="name">Por nombre</option>
                <option value="recent">Modificadas recientemente</option>
              </select>
            </label>
            <button type="button" className="btn btn--primary" onClick={() => setCreating(true)}>
              Nueva carpeta
            </button>
          </div>
        </div>
        {foldersError && <div className="notice notice--error">{foldersError}</div>}
        {folders === null && !foldersError && <p>Cargando…</p>}
        {folders?.length === 0 && <div className="empty">Todavía no hay carpetas. Creá la primera con “Nueva carpeta”.</div>}
        {folders && folders.length > 0 && (
          <div className="grid grid--row" ref={setRow} data-testid="folder-row">
            {folders.map((f) => (
              <FolderCard
                key={f.id}
                folder={f}
                dragProps={sortable.itemProps(f.id)}
                onChanged={refresh}
                onPickCover={cover.pick}
                onMove={folderSort === "manual" ? (d) => sortable.move(f.id, d) : undefined}
              />
            ))}
          </div>
        )}
      </section>

      <section className="section" aria-labelledby="recientes">
        <div className="section__head">
          <h2 id="recientes">Recientes</h2>
        </div>
        {recentError && <div className="notice notice--error">{recentError}</div>}
        {recent === null && !recentError && <p>Cargando…</p>}
        {recent?.length === 0 && <div className="empty">Los documentos que abras o modifiques van a aparecer acá.</div>}
        {recent && recent.length > 0 && (
          <div className="grid grid--recent" ref={setRecentGrid} data-testid="recent-grid">
            {recent.slice(0, recentCount(recentCols)).map((d) => (
              <DocCard key={d.id} doc={d} onChanged={refresh} onPickCover={cover.pick} showFolder />
            ))}
          </div>
        )}
      </section>

      {cover.element}
      <PromptModal
        open={creating}
        title="Nueva carpeta"
        label="Nombre de la carpeta"
        confirmText="Crear"
        onClose={() => setCreating(false)}
        onConfirm={async (name) => {
          const created = await api<{ id: string }>("/api/folders", { method: "POST", json: { name } });
          showFolder.current = created.id;
          await reloadFolders();
        }}
      />
    </div>
  );
}
