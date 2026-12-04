"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import Link from "next/link";
import type { DocumentDTO, FolderDTO, PublicProfileDTO, ShelfDTO, ShelfFolderDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";

/** How long the panel waits before closing when the mouse leaves it (to cross the gap to the line). */
const CLOSE_DELAY = 350;
const PANEL_MAX = 560;
const PANEL_MIN = 300;

/**
 * Biblioteca (0.3.8): what the owner shows of their library, besides Favoritos. On the profile it is
 * a thin vertical line on the right, the color of the background but visible; with the mouse over
 * it (or a click, which keeps it open) a dark panel opens beside the card, never over it nor the
 * banner, with the shown folders as small cards with their covers. Opening a folder shows its
 * documents, which others open in the reading view (read and comment, never change). The owner
 * chooses which folders are shown and, in each one, which documents (all, by default).
 */
export function ProfileShelf({ profile }: { profile: PublicProfileDTO }) {
  const toast = useToast();
  const [shelf, setShelf] = useState<ShelfDTO | null>(null);
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickingDocs, setPickingDocs] = useState<ShelfFolderDTO | null>(null);
  const [box, setBox] = useState<CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<number | null>(null);
  const modalOpen = picking || pickingDocs !== null;

  const load = useCallback(async () => {
    try {
      setShelf(await api<ShelfDTO>(`/api/people/${profile.id}/shelf`));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [profile.id, toast]);
  useEffect(() => {
    void load();
  }, [load, profile.canSee]);

  // Beside the card: from the end of the banner (or the top bar, once scrolled) to the line, at most 560px wide.
  const measure = useCallback(() => {
    const card = document.querySelector(".pp-card") as HTMLElement | null;
    const cover = card?.querySelector(".pp-cover") as HTMLElement | null;
    const topbar = document.querySelector(".topbar")?.getBoundingClientRect().bottom ?? 0;
    const lineLeft = window.innerWidth - 40;
    const right = card?.getBoundingClientRect().right ?? 0;
    const room = lineLeft - (right + 24);
    const width = room >= PANEL_MIN ? Math.min(room, PANEL_MAX) : Math.min(380, window.innerWidth - 56);
    const top = Math.max(topbar + 12, (cover?.getBoundingClientRect().bottom ?? topbar) + 12);
    setBox({ top, width, maxHeight: Math.max(220, window.innerHeight - top - 24) });
  }, []);

  const cancelClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  const show = () => {
    cancelClose();
    if (!open) {
      measure();
      setOpen(true);
    }
  };
  const close = useCallback(() => {
    cancelClose();
    setOpen(false);
    setPinned(false);
    setFolderId(null);
  }, []);
  const leave = () => {
    if (pinned || modalOpen) return;
    cancelClose();
    closeTimer.current = window.setTimeout(close, CLOSE_DELAY);
  };

  // While open: it follows the page (scroll, window size); Escape or a click outside closes it.
  useEffect(() => {
    if (!open) return;
    const main = document.getElementById("contenido");
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("dialog[open]")) close();
    };
    const onDown = (e: MouseEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if (root.current && !root.current.contains(e.target as Node)) close();
    };
    window.addEventListener("resize", measure);
    main?.addEventListener("scroll", measure, { passive: true });
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("resize", measure);
      main?.removeEventListener("scroll", measure);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open, measure, close]);
  useEffect(() => () => cancelClose(), []);

  const folders = shelf?.folders ?? [];
  const folder = folderId ? (folders.find((f) => f.id === folderId) ?? null) : null;
  const read = (docId: string) => `/perfil/${profile.id}/leer/${docId}`;
  // Someone who shows nothing: no line for visitors (the owner always has it, to choose).
  if (!profile.isMe && shelf && folders.length === 0) return null;

  return (
    <div className="pp-lib" ref={root} data-open={open ? "true" : undefined}>
      <button
        type="button"
        className="pp-lib__line"
        aria-label="Biblioteca"
        aria-expanded={open}
        aria-controls="pp-lib-panel"
        title="Biblioteca"
        onMouseEnter={show}
        onMouseLeave={leave}
        onClick={() => {
          if (pinned) close();
          else {
            show();
            setPinned(true);
          }
        }}
      >
        <span className="pp-lib__stroke" aria-hidden="true" />
      </button>

      {open && (
        <section id="pp-lib-panel" className="pp-lib__panel" aria-label="Biblioteca" style={box} onMouseEnter={cancelClose} onMouseLeave={leave} data-testid="biblioteca">
          <header className="pp-lib__head">
            {folder ? (
              <>
                <button type="button" className="pp-lib__back" onClick={() => setFolderId(null)} aria-label="Volver a las carpetas">
                  ‹
                </button>
                <h2 className="pp-lib__title" title={folder.name}>
                  {folder.name}
                </h2>
                {profile.isMe && (
                  <button type="button" className="btn btn--small" onClick={() => setPickingDocs(folder)}>
                    Elegir documentos
                  </button>
                )}
              </>
            ) : (
              <>
                <h2 className="pp-lib__title">Biblioteca</h2>
                {profile.isMe && (
                  <button type="button" className="btn btn--small" onClick={() => setPicking(true)} title="Elegir qué carpetas se ven en tu perfil">
                    Elegir carpetas
                  </button>
                )}
              </>
            )}
          </header>

          <div className="pp-lib__body">
            {!shelf && <p className="pp-lib__empty">Cargando…</p>}
            {shelf && !folder && folders.length === 0 && (
              <p className="pp-lib__empty">{profile.isMe ? "Elegí qué carpetas mostrar. Las demás siguen privadas." : "Nada para mostrar"}</p>
            )}
            {!folder && folders.length > 0 && (
              <ul className="pp-lib__grid">
                {folders.map((f) => (
                  <li key={f.id}>
                    <button type="button" className="pp-lib__card" onClick={() => setFolderId(f.id)} title={f.name}>
                      <MiniCover src={f.coverUrl} placeholder={f.name.slice(0, 1).toUpperCase()} />
                      <span className="pp-lib__name">{f.name}</span>
                      <small>{f.documents.length === 1 ? "1 documento" : `${f.documents.length} documentos`}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {folder && folder.documents.length === 0 && (
              <p className="pp-lib__empty">{profile.isMe ? "No se ve ningún documento de esta carpeta. Tocá «Elegir documentos»." : "Sin documentos para leer"}</p>
            )}
            {folder && folder.documents.length > 0 && (
              <ul className="pp-lib__grid">
                {folder.documents.map((d) => (
                  <li key={d.id}>
                    <Link href={read(d.id)} className="pp-lib__card" title={`Leer «${d.title}»`}>
                      <MiniCover src={d.coverUrl} placeholder={d.ext.toUpperCase()} />
                      <span className="pp-lib__name">{d.title}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {profile.isMe && (
            <p className="pp-lib__note">
              {folder
                ? folder.chosen
                  ? "Se ven solo los documentos que elegiste."
                  : "Se ven todos sus documentos de texto, también los que agregues."
                : "Así lo ven los demás: pueden leer y comentar, no cambiar."}
            </p>
          )}
        </section>
      )}

      {profile.isMe && (
        <FolderPicker
          open={picking}
          current={folders.map((f) => f.id)}
          onClose={() => setPicking(false)}
          onSaved={(s) => {
            setShelf(s);
            setPicking(false);
          }}
        />
      )}
      {profile.isMe && (
        <DocPicker
          folder={pickingDocs}
          onClose={() => setPickingDocs(null)}
          onSaved={(s) => {
            setShelf(s);
            setPickingDocs(null);
          }}
        />
      )}
    </div>
  );
}

/** A small cover: the image, or the initial (folders) or the format (documents). */
function MiniCover({ src, placeholder }: { src: string | null; placeholder: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="pp-lib__cover">
      {src && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <span aria-hidden="true">{placeholder}</span>
      )}
    </span>
  );
}

/**
 * Which documents of a folder of the Biblioteca are shown: all of them (also the ones added later,
 * the default) or only the ones chosen.
 */
function DocPicker({ folder, onClose, onSaved }: { folder: ShelfFolderDTO | null; onClose: () => void; onSaved: (s: ShelfDTO) => void }) {
  const toast = useToast();
  const [docs, setDocs] = useState<DocumentDTO[] | null>(null);
  const [all, setAll] = useState(true);
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!folder) return;
    setAll(!folder.chosen);
    setChosen(folder.documents.map((d) => d.id));
    setDocs(null);
    api<{ documents: DocumentDTO[] }>(`/api/folders/${folder.id}/documents`)
      .then((r) => setDocs(r.documents.filter((d) => d.editable)))
      .catch((e) => {
        setDocs([]);
        toast.error(errorMessage(e));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder]);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  return (
    <Modal
      open={folder !== null}
      title={`Documentos de «${folder?.name ?? ""}» en tu perfil`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy || !folder}
            onClick={async () => {
              if (!folder) return;
              setBusy(true);
              try {
                onSaved(await api<ShelfDTO>(`/api/profile/folders/${folder.id}`, { method: "PUT", json: { docIds: all ? null : chosen } }));
              } catch (e) {
                toast.error(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Guardar
          </button>
        </>
      }
    >
      <div className="choice-list" role="radiogroup" aria-label="Qué documentos se ven">
        <label className="pick-row">
          <input type="radio" name="pp-lib-docs" checked={all} onChange={() => setAll(true)} />
          <span>Todos sus documentos de texto (también los que agregues después)</span>
        </label>
        <label className="pick-row">
          <input type="radio" name="pp-lib-docs" checked={!all} onChange={() => setAll(false)} />
          <span>Solo los que elijo</span>
        </label>
      </div>
      {!all && !docs && <p>Cargando…</p>}
      {!all && docs && docs.length === 0 && <p>Esta carpeta no tiene documentos de texto.</p>}
      {!all && docs && docs.length > 0 && (
        <ul className="pick-list">
          {docs.map((d) => (
            <li key={d.id}>
              <label>
                <input type="checkbox" checked={chosen.includes(d.id)} onChange={() => toggle(d.id)} />
                <span className="grow">{d.fileName}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/** Choose which of your folders appear on your profile. */
function FolderPicker({ open, current, onClose, onSaved }: { open: boolean; current: string[]; onClose: () => void; onSaved: (s: ShelfDTO) => void }) {
  const toast = useToast();
  const [chosen, setChosen] = useState<string[]>(current);
  const [busy, setBusy] = useState(false);
  // Every folder, also those inside others (each one is shown on its own: «Facultad › Cálculos»).
  const [folders, setFolders] = useState<FolderDTO[] | null>(null);
  useEffect(() => {
    if (!open) return;
    setChosen(current);
    setFolders(null);
    api<{ folders: FolderDTO[] }>("/api/folders?all=1")
      .then((r) => setFolders(r.folders))
      .catch((e) => {
        setFolders([]);
        toast.error(errorMessage(e));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  return (
    <Modal
      open={open}
      title="Carpetas en tu perfil"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                onSaved(await api<ShelfDTO>("/api/profile/folders", { method: "PUT", json: { ids: chosen } }));
              } catch (e) {
                toast.error(errorMessage(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Guardar
          </button>
        </>
      }
    >
      <p style={{ marginTop: 0 }}>
        Quien pueda ver tu perfil va a ver estas carpetas y podrá leer y comentar sus documentos de texto, sin cambiarlos. Las carpetas que no marques siguen
        siendo privadas.
      </p>
      {!folders && <p>Cargando…</p>}
      {folders && folders.length === 0 && <p>Todavía no tenés carpetas.</p>}
      {folders && folders.length > 0 && (
        <ul className="pick-list">
          {folders.map((f) => (
            <li key={f.id}>
              <label>
                <input type="checkbox" checked={chosen.includes(f.id)} onChange={() => toggle(f.id)} />
                <span className="grow">
                  {f.pathName ?? f.name}
                  <small> · {f.documentCount} documento{f.documentCount === 1 ? "" : "s"}</small>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
