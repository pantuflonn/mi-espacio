"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { DocumentDTO, PublicProfileDTO, ShowcaseItemDTO } from "@/shared/types";
import { api, errorMessage, formatDate } from "../api";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";

export const FAVORITES_MAX = 4;

/**
 * Favoritos: up to four documents of the profile's owner, shown by their cover. The cover opens the
 * document in the reading view (never the editor). Choosing or removing a favorite only changes
 * what the profile shows: the documents stay in the library as they are, and nothing appears here
 * unless the owner chose it.
 */
export function Favorites({ profile, onChanged }: { profile: PublicProfileDTO; onChanged: (items: ShowcaseItemDTO[]) => void }) {
  const toast = useToast();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const items = profile.showcase;
  if (!profile.isMe && items.length === 0) return null;

  const save = async (ids: string[]) => {
    setBusy(true);
    try {
      onChanged(await api<ShowcaseItemDTO[]>("/api/profile/showcase", { method: "PUT", json: { ids } }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="favorites" aria-labelledby="favoritos">
      <div className="favorites__head">
        <h2 id="favoritos">Favoritos</h2>
        {profile.isMe && (
          <>
            <span className="favorites__count">{items.length}/{FAVORITES_MAX}</span>
            <button type="button" className="btn btn--small" onClick={() => setPicking(true)} disabled={busy}>Elegir</button>
          </>
        )}
      </div>
      {profile.isMe && items.length === 0 && (
        <p className="favorites__empty">Elegí hasta {FAVORITES_MAX} documentos para mostrarlos acá. Quien los abra solo puede leerlos y comentarlos.</p>
      )}
      <div className="fav-grid">
        {items.map((item) => (
          <article className="fav-card" key={item.id} data-testid="favorite">
            <Link className="fav-cover" href={`/perfil/${profile.id}/leer/${item.id}`} title={`Leer «${item.title}»`} aria-label={`Leer «${item.title}»`}>
              {item.coverUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={item.coverUrl} alt="" />
              ) : (
                <span className="fav-cover__blank">
                  <span className="fav-cover__title">{item.title}</span>
                </span>
              )}
            </Link>
            <div className="fav-info">
              <span className="fav-title" title={item.title}>{item.title}</span>
              <span className="fav-meta">
                .{item.ext} · {formatDate(item.updatedAt)}
              </span>
            </div>
            {profile.isMe && (
              <button
                type="button"
                className="fav-remove"
                title="Quitar de Favoritos (el documento sigue en tu biblioteca)"
                aria-label={`Quitar «${item.title}» de Favoritos`}
                disabled={busy}
                onClick={() => void save(items.filter((x) => x.id !== item.id).map((x) => x.id))}
              >
                ×
              </button>
            )}
          </article>
        ))}
        {profile.isMe &&
          Array.from({ length: FAVORITES_MAX - items.length }, (_, i) => (
            <button key={`vacio-${i}`} type="button" className="fav-card fav-card--empty" onClick={() => setPicking(true)} disabled={busy}>
              <span>+ Agregar</span>
            </button>
          ))}
      </div>
      {profile.isMe && (
        <FavoritesPicker
          open={picking}
          current={items.map((s) => s.id)}
          onClose={() => setPicking(false)}
          onSave={async (ids) => {
            await save(ids);
            setPicking(false);
          }}
        />
      )}
    </section>
  );
}

function FavoritesPicker({ open, current, onClose, onSave }: { open: boolean; current: string[]; onClose: () => void; onSave: (ids: string[]) => Promise<void> }) {
  const toast = useToast();
  const [docs, setDocs] = useState<DocumentDTO[] | null>(null);
  const [chosen, setChosen] = useState<string[]>(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setChosen(current);
    api<DocumentDTO[]>("/api/documents")
      .then((d) => setDocs(d.filter((x) => x.editable)))
      .catch((e) => toast.error(errorMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : c.length < FAVORITES_MAX ? [...c, id] : c));
  return (
    <Modal
      open={open}
      title="Elegir favoritos"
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
                await onSave(chosen);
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
        Elegí hasta {FAVORITES_MAX} ({chosen.length}/{FAVORITES_MAX}). Aparecen en tu perfil en este orden; quien los abra los ve en modo lectura y puede
        comentarlos, pero no cambiarlos. Tus otros documentos siguen siendo privados.
      </p>
      {!docs && <p>Cargando…</p>}
      {docs && docs.length === 0 && <p>Todavía no tenés documentos de texto.</p>}
      {docs && docs.length > 0 && (
        <ul className="pick-list">
          {docs.map((d) => {
            const n = chosen.indexOf(d.id);
            return (
              <li key={d.id}>
                <label>
                  <input type="checkbox" checked={n >= 0} disabled={n < 0 && chosen.length >= FAVORITES_MAX} onChange={() => toggle(d.id)} />
                  <span className="grow">
                    {d.title}
                    <small> · {d.folderName} · .{d.ext}</small>
                  </span>
                  {n >= 0 && <span className="pick-list__n">{n + 1}</span>}
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
