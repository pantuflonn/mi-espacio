"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { InboxDTO, InboxItemDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { Avatar } from "./Profile";
import { useToast } from "./Toasts";

/** How often the bell asks for news while the window is in front. */
const EVERY_MS = 90_000;

function ago(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "recién";
  const m = Math.round(s / 60);
  if (m < 60) return `hace ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `hace ${h} h`;
  const d = Math.round(h / 24);
  if (d < 7) return `hace ${d} d`;
  return new Date(ms).toLocaleDateString("es-AR", { day: "numeric", month: "short" });
}

function what(item: InboxItemDTO): string {
  switch (item.kind) {
    case "follow":
      return "te empezó a seguir";
    case "request":
      return "quiere seguirte";
    case "comment":
      return `comentó en «${item.docTitle}»`;
    case "reply":
      return `te respondió en «${item.docTitle}»`;
  }
}

function Bell() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

/**
 * The bell at the top right: who followed you, who asks to, who commented on what you show and who
 * answered you. A red number says how many are new (on this PC); opening the list marks them seen.
 */
export function InboxButton() {
  const router = useRouter();
  const toast = useToast();
  const [data, setData] = useState<InboxDTO | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // What was new when the list was opened stays marked while it is open.
  const [newSince, setNewSince] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const d = await api<InboxDTO>("/api/inbox");
      setData(d);
      setError(null);
      return d;
    } catch (e) {
      setError(errorMessage(e));
      return null;
    }
  }, []);

  // Now, every little while with the window in front, and when coming back to it.
  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, EVERY_MS);
    const onVisible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const show = async () => {
    setOpen(true);
    setLoading(true);
    const d = (await load()) ?? data;
    setLoading(false);
    if (!d) return;
    setNewSince(d.seenAt);
    const newest = d.items.reduce((m, i) => Math.max(m, i.at), 0);
    if (newest > d.seenAt) {
      setData({ ...d, unread: 0, seenAt: newest });
      void api("/api/inbox/seen", { method: "POST", json: { upTo: newest } }).catch(() => undefined);
    }
  };

  const answer = async (item: InboxItemDTO, accept: boolean) => {
    setBusy(item.id);
    try {
      await api(`/api/follow-requests/${item.person.id}`, { method: accept ? "POST" : "DELETE" });
      toast.info(accept ? `${item.person.name} ahora te sigue` : "Solicitud rechazada");
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  if (!data?.available) return null;
  const unread = data.unread;
  return (
    <div className="inbox" ref={root}>
      <button
        type="button"
        className="inbox__button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={unread ? `Bandeja de entrada: ${unread} nuevo${unread > 1 ? "s" : ""}` : "Bandeja de entrada"}
        title="Bandeja de entrada"
        onClick={() => (open ? setOpen(false) : void show())}
      >
        <Bell />
        {unread > 0 && <span className="inbox__count">{unread > 99 ? "99+" : unread}</span>}
      </button>
      {open && (
        <div className="inbox__panel" role="dialog" aria-label="Bandeja de entrada">
          <div className="inbox__head">Bandeja de entrada</div>
          {error && !data.items.length && <div className="notice notice--error">{error}</div>}
          {loading && !data.items.length && <p className="inbox__empty">Cargando…</p>}
          {!loading && !error && data.items.length === 0 && <p className="inbox__empty">Nada por ahora. Acá vas a ver quién te sigue, quién te comenta y quién te responde.</p>}
          {data.items.length > 0 && (
            <ul className="inbox__list">
              {data.items.map((item) => (
                <li key={item.id} className={item.at > newSince ? "inbox__item inbox__item--new" : "inbox__item"}>
                  <button
                    type="button"
                    className="inbox__go"
                    onClick={() => {
                      setOpen(false);
                      router.push(item.href);
                    }}
                  >
                    <Avatar profile={{ displayName: item.person.name, avatarUrl: item.person.avatarUrl, hasOwnAvatar: false }} size={34} />
                    <span className="inbox__text">
                      <span>
                        <strong>{item.person.name}</strong> {what(item)}
                      </span>
                      {item.text && <span className="inbox__quote">{item.text}</span>}
                      <small>{ago(item.at)}</small>
                    </span>
                  </button>
                  {item.kind === "request" && (
                    <span className="inbox__actions">
                      <button type="button" className="btn btn--small btn--primary" disabled={busy === item.id} onClick={() => void answer(item, true)}>Aceptar</button>
                      <button type="button" className="btn btn--small" disabled={busy === item.id} onClick={() => void answer(item, false)}>Rechazar</button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
