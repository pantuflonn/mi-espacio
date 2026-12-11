"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import type { FollowRequestDTO, PersonDTO, ReportReason } from "@/shared/types";
import { api, errorMessage } from "../api";
import { Modal } from "./Modal";
import { APP_NAME } from "@/shared/brand";
import { Avatar } from "./Profile";
import { useToast } from "./Toasts";

/** A list of people: photo, name and @username, with optional buttons on each row. */
export function PeopleList({
  people,
  onNavigate,
  actions,
}: {
  people: PersonDTO[];
  onNavigate?: () => void;
  actions?: (p: PersonDTO) => ReactNode;
}) {
  return (
    <ul className="people">
      {people.map((p) => (
        <li key={p.id} className="people__row">
          <Link href={p.isMe ? "/perfil" : `/perfil/${p.id}`} onClick={onNavigate} className="people__item">
            <Avatar profile={{ displayName: p.displayName, avatarUrl: p.avatarUrl, hasOwnAvatar: false }} size={32} />
            <span className="grow people__who">
              <span className="people__name">
                {p.displayName}
                {p.private && <span className="people__lock" title="Perfil privado" aria-label="Perfil privado">🔒</span>}
              </span>
              <small>@{p.username}</small>
            </span>
            {p.isMe ? <small>vos</small> : p.iFollow ? <small>siguiendo</small> : p.requested ? <small>solicitado</small> : null}
          </Link>
          {actions && <span className="people__actions">{actions(p)}</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Followers and following of a profile, in one window with two tabs. On your own profile you can
 * take someone out of your followers.
 */
export function FollowListModal({
  open,
  profileId,
  isMe,
  initial,
  onTab,
  onClose,
  onChanged,
}: {
  open: boolean;
  profileId: string;
  isMe: boolean;
  initial: "followers" | "following";
  /** The tab changed (the profile keeps it in the address). */
  onTab?: (tab: "followers" | "following") => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const [tab, setTab] = useState(initial);
  const [people, setPeople] = useState<PersonDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setTab(initial);
  }, [open, initial]);
  useEffect(() => {
    if (!open) return;
    setPeople(null);
    setError(null);
    api<PersonDTO[]>(`/api/people/${profileId}/${tab}`)
      .then(setPeople)
      .catch((e) => setError(errorMessage(e)));
  }, [open, profileId, tab]);

  return (
    <Modal open={open} title={tab === "followers" ? "Seguidores" : "Seguidos"} onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Cerrar</button>}>
      <div className="tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "followers"} className="tabs__tab" onClick={() => (setTab("followers"), onTab?.("followers"))}>Seguidores</button>
        <button type="button" role="tab" aria-selected={tab === "following"} className="tabs__tab" onClick={() => (setTab("following"), onTab?.("following"))}>Seguidos</button>
      </div>
      {error && <div className="notice notice--error">{error}</div>}
      {!people && !error && <p>Cargando…</p>}
      {people && people.length === 0 && <p className="settings__note">{tab === "followers" ? "Todavía nadie." : "Todavía no sigue a nadie."}</p>}
      {people && people.length > 0 && (
        <PeopleList
          people={people}
          onNavigate={onTab ? undefined : onClose}
          actions={
            isMe && tab === "followers"
              ? (p) => (
                  <button
                    type="button"
                    className="btn btn--small"
                    title="Deja de seguirte (no se le avisa)"
                    onClick={async () => {
                      try {
                        await api(`/api/followers/${p.id}`, { method: "DELETE" });
                        setPeople((list) => list?.filter((x) => x.id !== p.id) ?? null);
                        onChanged();
                      } catch (e) {
                        toast.error(errorMessage(e));
                      }
                    }}
                  >
                    Quitar
                  </button>
                )
              : undefined
          }
        />
      )}
    </Modal>
  );
}

/** Requests to follow your private profile: accept or turn down each one. */
export function RequestsModal({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const [list, setList] = useState<FollowRequestDTO[] | null>(null);
  useEffect(() => {
    if (!open) return;
    setList(null);
    api<FollowRequestDTO[]>("/api/follow-requests")
      .then(setList)
      .catch((e) => toast.error(errorMessage(e)));
  }, [open, toast]);
  const answer = async (p: PersonDTO, accept: boolean) => {
    try {
      setList(await api<FollowRequestDTO[]>(`/api/follow-requests/${p.id}`, { method: accept ? "POST" : "DELETE" }));
      onChanged();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  return (
    <Modal open={open} title="Solicitudes para seguirte" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Cerrar</button>}>
      <p className="settings__note" style={{ marginTop: 0 }}>Tu perfil es privado: quien aceptes va a ver tus favoritos, tus carpetas visibles y a quién seguís.</p>
      {!list && <p>Cargando…</p>}
      {list && list.length === 0 && <p className="settings__note">No hay solicitudes pendientes.</p>}
      {list && list.length > 0 && (
        <PeopleList
          people={list}
          onNavigate={onClose}
          actions={(p) => (
            <>
              <button type="button" className="btn btn--small btn--primary" onClick={() => void answer(p, true)}>Aceptar</button>
              <button type="button" className="btn btn--small" onClick={() => void answer(p, false)}>Rechazar</button>
            </>
          )}
        />
      )}
    </Modal>
  );
}

export const REPORT_REASONS: { id: ReportReason; label: string }[] = [
  { id: "spam", label: "Spam o publicidad" },
  { id: "acoso", label: "Acoso o insultos" },
  { id: "inapropiado", label: "Contenido inapropiado" },
  { id: "suplantacion", label: "Se hace pasar por otra persona" },
  { id: "otro", label: "Otro motivo" },
];

/**
 * Reports a profile (`targetId`) or a comment (`commentId`) to the administrator, and optionally
 * blocks its author at the same time. The reported person isn't told.
 */
export function ReportDialog({
  open,
  targetId,
  commentId,
  name,
  onClose,
  onBlocked,
}: {
  open: boolean;
  targetId: string;
  commentId?: string;
  name: string;
  onClose: () => void;
  onBlocked?: () => void;
}) {
  const toast = useToast();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState("");
  const [alsoBlock, setAlsoBlock] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setReason(null);
      setDetails("");
      setAlsoBlock(false);
      setBusy(false);
    }
  }, [open]);
  const send = async () => {
    if (!reason) return;
    setBusy(true);
    try {
      await api("/api/reports", { method: "POST", json: commentId ? { commentId, reason, details } : { targetId, reason, details } });
      if (alsoBlock) {
        await api(`/api/people/${targetId}/block`, { method: "POST" });
        onBlocked?.();
      }
      toast.info(alsoBlock ? "Reporte enviado y cuenta bloqueada" : "Reporte enviado. Gracias por avisar.");
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      title={commentId ? `Reportar comentario de ${name}` : `Reportar a ${name}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="btn btn--primary" disabled={!reason || busy} onClick={() => void send()}>
            {busy ? "Enviando…" : "Enviar reporte"}
          </button>
        </>
      }
    >
      <p className="settings__note" style={{ marginTop: 0 }}>El reporte le llega a quien administra {APP_NAME}. {name} no se entera de que lo reportaste.</p>
      <fieldset className="report-reasons">
        <legend className="visually-hidden">Motivo</legend>
        {REPORT_REASONS.map((r) => (
          <label key={r.id} className="choice" data-selected={reason === r.id}>
            <input type="radio" name="motivo" checked={reason === r.id} onChange={() => setReason(r.id)} />
            <span>{r.label}</span>
          </label>
        ))}
      </fieldset>
      <label className="field" style={{ marginTop: 12 }}>
        <span>Detalles (opcional)</span>
        <textarea rows={3} maxLength={1000} value={details} onChange={(e) => setDetails(e.target.value)} placeholder="Contá qué pasó" />
      </label>
      <label className="switch">
        <input type="checkbox" checked={alsoBlock} onChange={(e) => setAlsoBlock(e.target.checked)} />
        Bloquear también a {name}
      </label>
    </Modal>
  );
}
