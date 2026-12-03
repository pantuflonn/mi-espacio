"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import type { FolderDTO, PublicProfileDTO, ShelfDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";

type Row = "documentos" | "carpetas";

/**
 * The column beside the profile (Documentos · Carpetas): what the owner shows of their library.
 * Only the folders they chose appear, with their text documents, which others open in the reading
 * view (read and comment, never change). Everything else stays private.
 */
export function ProfileShelf({ profile }: { profile: PublicProfileDTO }) {
  const toast = useToast();
  const [shelf, setShelf] = useState<ShelfDTO | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [folderOpen, setFolderOpen] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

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

  const documents = useMemo(() => (shelf?.folders.flatMap((f) => f.documents) ?? []).sort((a, b) => b.updatedAt - a.updatedAt), [shelf]);
  const folders = shelf?.folders ?? [];
  const read = (docId: string) => `/perfil/${profile.id}/leer/${docId}`;
  const toggle = (row: Row) => setOpen((o) => (o === row ? null : row));
  // Someone who shows nothing: no empty panel for visitors (the owner always sees it, to choose).
  if (!profile.isMe && shelf && folders.length === 0) return null;

  return (
    <aside className="pp-shelf" aria-label="Documentos y carpetas del perfil">
      <div className="pp-shelf__head">
        <span className="pp-shelf__title">Biblioteca</span>
        {profile.isMe && (
          <button type="button" className="btn btn--small" onClick={() => setPicking(true)} title="Elegir qué carpetas se ven en tu perfil">
            Elegir
          </button>
        )}
      </div>

      <div className="pp-shelf__row">
        <button type="button" className="pp-shelf__toggle" aria-expanded={open === "documentos"} onClick={() => toggle("documentos")}>
          <span>Documentos</span>
          <span className="pp-shelf__count">{shelf ? documents.length : "…"}</span>
        </button>
        {open === "documentos" && (
          <ul className="pp-shelf__list">
            {documents.length === 0 && <li className="pp-shelf__empty">Nada para mostrar</li>}
            {documents.map((d) => (
              <li key={d.id}>
                <Link href={read(d.id)} title={`Leer «${d.title}»`}>
                  <span className="pp-shelf__name">{d.title}</span>
                  <small>{d.folderName}</small>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="pp-shelf__row">
        <button type="button" className="pp-shelf__toggle" aria-expanded={open === "carpetas"} onClick={() => toggle("carpetas")}>
          <span>Carpetas</span>
          <span className="pp-shelf__count">{shelf ? folders.length : "…"}</span>
        </button>
        {open === "carpetas" && (
          <ul className="pp-shelf__list">
            {folders.length === 0 && <li className="pp-shelf__empty">{profile.isMe ? "Ninguna carpeta a la vista" : "Nada para mostrar"}</li>}
            {folders.map((f) => (
              <li key={f.id}>
                <button type="button" className="pp-shelf__folder" aria-expanded={folderOpen === f.id} onClick={() => setFolderOpen((o) => (o === f.id ? null : f.id))}>
                  <span className="pp-shelf__name">{f.name}</span>
                  <small>{f.documents.length}</small>
                </button>
                {folderOpen === f.id && (
                  <ul className="pp-shelf__sub">
                    {f.documents.length === 0 && <li className="pp-shelf__empty">Sin documentos de texto</li>}
                    {f.documents.map((d) => (
                      <li key={d.id}>
                        <Link href={read(d.id)} title={`Leer «${d.title}»`}>
                          <span className="pp-shelf__name">{d.title}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      {profile.isMe && (
        <p className="pp-shelf__note">
          {shelf && folders.length === 0 ? "Elegí qué carpetas mostrar. Las demás siguen privadas." : "Así lo ven los demás: pueden leer y comentar, no cambiar."}
        </p>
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
    </aside>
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
