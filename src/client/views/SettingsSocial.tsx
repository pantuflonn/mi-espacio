"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { SettingsLink } from "../settingsNav";
import { APP_NAME } from "@/shared/brand";
import type { FollowRequestDTO, PersonDTO, ReportDTO, SuspendedDTO } from "@/shared/types";
import { api, errorMessage, formatDate } from "../api";
import { ConfirmModal } from "../components/Modal";
import { PeopleList, REPORT_REASONS } from "../components/People";
import { useToast } from "../components/Toasts";
import { useWorkspace } from "../components/Workspace";
import { SettingsGroup, SettingsPanel } from "./SettingsPanel";

/**
 * Ajustes › Privacidad: whether the profile is public or private (and the requests to follow it),
 * and blocking: find someone to block, and the accounts you blocked.
 */
export function PrivacySection() {
  const toast = useToast();
  const [priv, setPriv] = useState<boolean | null>(null);
  const [savingPriv, setSavingPriv] = useState(false);
  const [blocked, setBlocked] = useState<PersonDTO[] | null>(null);
  const [requests, setRequests] = useState<FollowRequestDTO[] | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<PersonDTO[] | null>(null);
  const [toBlock, setToBlock] = useState<PersonDTO | null>(null);

  const load = useCallback(async () => {
    const [p, b] = await Promise.all([api<{ private: boolean }>("/api/profile"), api<PersonDTO[]>("/api/blocks")]);
    setPriv(p.private);
    setBlocked(b);
    setRequests(p.private ? await api<FollowRequestDTO[]>("/api/follow-requests").catch(() => []) : []);
  }, []);
  useEffect(() => {
    load().catch((e) => toast.error(errorMessage(e)));
  }, [load, toast]);

  // Who to block: people by name or @username (as the top bar's search), without you.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setFound(null);
      return;
    }
    const t = window.setTimeout(() => {
      api<PersonDTO[]>(`/api/people?q=${encodeURIComponent(q)}`)
        .then((list) => setFound(list.filter((p) => !p.isMe)))
        .catch((e) => toast.error(errorMessage(e)));
    }, 300);
    return () => window.clearTimeout(t);
  }, [query, toast]);

  const setPrivate = async (value: boolean) => {
    setSavingPriv(true);
    setPriv(value);
    try {
      const p = await api<{ private: boolean }>("/api/profile", { method: "PATCH", json: { private: value } });
      setPriv(p.private);
      setRequests(p.private ? await api<FollowRequestDTO[]>("/api/follow-requests").catch(() => []) : []);
      toast.info(p.private ? "Tu perfil ahora es privado" : "Tu perfil ahora es público");
    } catch (e) {
      setPriv(!value);
      toast.error(errorMessage(e));
    } finally {
      setSavingPriv(false);
    }
  };

  const answer = async (p: PersonDTO, accept: boolean) => {
    try {
      setRequests(await api<FollowRequestDTO[]>(`/api/follow-requests/${p.id}`, { method: accept ? "POST" : "DELETE" }));
      toast.info(accept ? `${p.displayName} ahora te sigue` : "Solicitud rechazada");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const blockedIds = new Set((blocked ?? []).map((b) => b.id));
  return (
    <SettingsPanel id="privacidad" title="Privacidad" intro="Quién ve tu perfil y a quién bloqueaste.">
      <SettingsGroup title="Perfil">
        <div className="set-row">
          <div className="set-row__text">
            <span className="set-row__label" id="perfil-privado">Perfil privado</span>
            <small>
              {priv
                ? "Los demás ven tu nombre y tu foto; para ver tus favoritos, tus carpetas y a quién seguís te mandan una solicitud."
                : "Cualquiera con cuenta ve tu perfil, tus favoritos y las carpetas que muestres."}
            </small>
          </div>
          <label className="toggle">
            <input
              type="checkbox"
              role="switch"
              aria-labelledby="perfil-privado"
              checked={!!priv}
              disabled={priv === null || savingPriv}
              onChange={(e) => void setPrivate(e.target.checked)}
            />
            <span className="toggle__track" aria-hidden="true" />
          </label>
        </div>
        <p className="settings__note">
          Tus demás carpetas y documentos son siempre privados: solo se ve lo que elegís mostrar en tu <Link href="/perfil">Perfil</Link>.
        </p>
      </SettingsGroup>

      {priv && (
        <SettingsGroup title={`Solicitudes para seguirte${requests && requests.length > 0 ? ` (${requests.length})` : ""}`}>
          {!requests && <p>Cargando…</p>}
          {requests && requests.length === 0 && <p className="settings__note">No hay solicitudes pendientes.</p>}
          {requests && requests.length > 0 && (
            <PeopleList
              people={requests}
              actions={(p) => (
                <>
                  <button type="button" className="btn btn--small btn--primary" onClick={() => void answer(p, true)}>
                    Aceptar
                  </button>
                  <button type="button" className="btn btn--small" onClick={() => void answer(p, false)}>
                    Rechazar
                  </button>
                </>
              )}
            />
          )}
        </SettingsGroup>
      )}

      <SettingsGroup title="Bloquear a alguien">
        <label className="field">
          <span className="visually-hidden">Buscar a quién bloquear</span>
          <input type="search" placeholder="Buscá por nombre o @usuario" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        {found && found.length === 0 && <p className="settings__note">Nadie con «{query.trim()}».</p>}
        {found && found.length > 0 && (
          <PeopleList
            people={found.slice(0, 8)}
            actions={(p) =>
              blockedIds.has(p.id) ? (
                <small>bloqueada</small>
              ) : (
                <button type="button" className="btn btn--small btn--danger" onClick={() => setToBlock(p)}>
                  Bloquear
                </button>
              )
            }
          />
        )}
        <p className="settings__note">También podés bloquear desde el perfil de cada persona (menú ⋯).</p>
      </SettingsGroup>

      <SettingsGroup title={`Cuentas bloqueadas${blocked && blocked.length > 0 ? ` (${blocked.length})` : ""}`}>
        {!blocked && <p>Cargando…</p>}
        {blocked && blocked.length === 0 && <p className="settings__note">No bloqueaste a nadie.</p>}
        {blocked && blocked.length > 0 && (
          <PeopleList
            people={blocked}
            actions={(p) => (
              <button
                type="button"
                className="btn btn--small"
                onClick={async () => {
                  try {
                    await api(`/api/people/${p.id}/block`, { method: "DELETE" });
                    setBlocked((list) => list?.filter((x) => x.id !== p.id) ?? null);
                    toast.info(`Desbloqueaste a ${p.displayName}`);
                  } catch (e) {
                    toast.error(errorMessage(e));
                  }
                }}
              >
                Desbloquear
              </button>
            )}
          />
        )}
      </SettingsGroup>

      <ConfirmModal
        open={toBlock !== null}
        title={`¿Bloquear a ${toBlock?.displayName ?? ""}?`}
        confirmText="Bloquear"
        danger
        onClose={() => setToBlock(null)}
        onConfirm={async () => {
          if (!toBlock) return;
          await api(`/api/people/${toBlock.id}/block`, { method: "POST" });
          toast.info(`Bloqueaste a ${toBlock.displayName}`);
          setBlocked(await api<PersonDTO[]>("/api/blocks"));
          setQuery("");
        }}
      >
        No va a poder ver tu perfil, tus favoritos ni tus carpetas, ni comentar tus documentos, y dejan de seguirse entre ustedes. No se le avisa. Podés
        desbloquearla cuando quieras.
      </ConfirmModal>
    </SettingsPanel>
  );
}

interface Overview {
  login: "google" | "none";
  desktop: boolean;
  googleConfigured: boolean;
  storageMode: "drive" | "local";
  signupOpen: boolean;
  allowList: boolean;
  accounts: number;
  openReports: number;
}

const reasonLabel = (id: string) => REPORT_REASONS.find((r) => r.id === id)?.label ?? id;

/**
 * Ajustes › Administración, only for the administrator (your account): signing in with Google,
 * who can create an account, reports and suspended accounts. The services' keys are loaded from
 * Conexiones › Configurar, also only by the administrator.
 */
export function AdminSection() {
  const { session } = useWorkspace();
  const toast = useToast();
  const [info, setInfo] = useState<Overview | null>(null);
  const [reports, setReports] = useState<ReportDTO[] | null>(null);
  const [suspended, setSuspended] = useState<SuspendedDTO[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const load = useCallback(async () => {
    const o = await api<Overview>("/api/admin");
    setInfo(o);
    if (o.login === "google") {
      const [r, s] = await Promise.all([api<ReportDTO[]>("/api/admin/reports"), api<SuspendedDTO[]>("/api/admin/suspended")]);
      setReports(r);
      setSuspended(s);
    }
  }, []);
  useEffect(() => {
    load().catch((e) => toast.error(errorMessage(e)));
  }, [load, toast]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      if (done) toast.info(done);
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const enableLogin = async () => {
    setBusy(true);
    try {
      const before = await api<{ pid?: number }>("/api/health").catch(() => null);
      const r = await api<{ restarting: boolean }>("/api/setup/login", { method: "PUT" });
      if (!r.restarting) {
        toast.info("Listo. Reiniciá la app (npm run detener y npm run iniciar) para aplicarlo.");
        setBusy(false);
        return;
      }
      setRestarting(true);
      // Wait for the restarted server (a new process) and go to the sign-in page.
      for (let i = 0; i < 60; i++) {
        await new Promise((ok) => setTimeout(ok, 1000));
        const now = await api<{ pid?: number }>("/api/health").catch(() => null);
        if (now && (!before?.pid || now.pid !== before.pid)) break;
      }
      window.location.href = "/login";
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  if (!session.isAdmin) return null;
  return (
    <SettingsPanel id="administracion" title="Administración" intro={`Solo tu cuenta ve esta sección: sos quien administra ${APP_NAME}.`}>
      {!info && <p>Cargando…</p>}

      {/* The desktop app already opens with the PC's account (and Google's sign-in would stay in the browser). */}
      {info && info.login === "none" && !info.desktop && (
        <SettingsGroup title="Inicio de sesión">
          <p className="settings__note">
            Ahora la app se abre sin cuenta, solo en esta PC. Con el inicio de sesión con Google activado, cada persona entra con su cuenta y tiene sus
            propias carpetas y documentos. La primera cuenta que entre se queda con los documentos que ya tenés acá y pasa a ser la administradora: entrá
            vos primero.
          </p>
          {info.googleConfigured ? (
            <button type="button" className="btn btn--primary btn--small" disabled={busy || restarting} onClick={() => void enableLogin()}>
              {restarting ? "Reiniciando…" : "Activar inicio de sesión con Google"}
            </button>
          ) : (
            <p className="settings__note">
              Para activarlo, primero cargá las claves de Google en <SettingsLink section="conexiones">Conexiones</SettingsLink> (Google Drive › Configurar).
            </p>
          )}
        </SettingsGroup>
      )}

      {info && info.login === "google" && (
        <>
          <SettingsGroup title="Cuentas">
          <label className="switch">
            <input
              type="checkbox"
              checked={info.signupOpen}
              disabled={busy || info.allowList}
              onChange={(e) => void act(() => api("/api/admin", { method: "PATCH", json: { signupOpen: e.target.checked } }))}
            />
            Cualquiera con una cuenta de Google puede crear su cuenta
          </label>
          <p className="settings__note">
            {info.allowList
              ? "La lista ALLOWED_EMAILS del archivo de configuración decide quién entra."
              : info.signupOpen
                ? "Registro abierto."
                : "Registro cerrado: solo entran las cuentas que ya existen."}{" "}
            Cuentas creadas: {info.accounts}.
          </p>
          </SettingsGroup>

          <SettingsGroup title={`Reportes${reports && reports.length > 0 ? ` (${reports.length})` : ""}`}>
          {!reports && <p>Cargando…</p>}
          {reports && reports.length === 0 && <p className="settings__note">No hay reportes pendientes.</p>}
          {reports && reports.length > 0 && (
            <ul className="list reports">
              {reports.map((r) => (
                <li key={r.id} className="report">
                  <div className="grow">
                    <div>
                      <strong>{reasonLabel(r.reason)}</strong> · {r.comment ? "comentario de " : "perfil de "}
                      <Link href={`/perfil/${r.target.id}`}>{r.target.name}</Link> <small>@{r.target.username}</small>
                      {r.target.suspended && <span className="pp-tag pp-tag--danger">Suspendida</span>}
                    </div>
                    {r.comment && (
                      <blockquote className="report__quote">
                        {r.comment.body}
                        {!r.comment.live && <small> (ya borrado)</small>}
                      </blockquote>
                    )}
                    {r.details && <p className="report__details">«{r.details}»</p>}
                    <small className="settings__note">
                      Lo reportó {r.reporter.name} (@{r.reporter.username}) · {formatDate(r.createdAt)}
                    </small>
                  </div>
                  <div className="report__actions">
                    <button type="button" className="btn btn--small" disabled={busy} onClick={() => void act(() => api(`/api/admin/reports/${r.id}`, { method: "POST", json: { action: "dismiss" } }), "Reporte descartado")}>
                      Descartar
                    </button>
                    {r.comment?.live && (
                      <button
                        type="button"
                        className="btn btn--small"
                        disabled={busy}
                        onClick={() => void act(() => api(`/api/admin/reports/${r.id}`, { method: "POST", json: { action: "delete-comment" } }), "Comentario borrado")}
                      >
                        Borrar comentario
                      </button>
                    )}
                    {!r.target.suspended && !r.target.isAdmin && (
                      <button
                        type="button"
                        className="btn btn--small btn--danger"
                        disabled={busy}
                        onClick={() =>
                          void act(() => api(`/api/admin/reports/${r.id}`, { method: "POST", json: { action: "suspend", reason: reasonLabel(r.reason) } }), "Cuenta suspendida")
                        }
                      >
                        Suspender cuenta
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
          </SettingsGroup>

          <SettingsGroup title="Cuentas suspendidas">
          {!suspended && <p>Cargando…</p>}
          {suspended && suspended.length === 0 && <p className="settings__note">Ninguna.</p>}
          {suspended && suspended.length > 0 && (
            <ul className="list">
              {suspended.map((s) => (
                <li key={s.id}>
                  <span className="grow">
                    <Link href={`/perfil/${s.id}`}>{s.name}</Link> <small>@{s.username} · desde {formatDate(s.since)}{s.reason ? ` · ${s.reason}` : ""}</small>
                  </span>
                  <button type="button" className="btn btn--small" disabled={busy} onClick={() => void act(() => api(`/api/admin/users/${s.id}/suspend`, { method: "DELETE" }), "Cuenta reactivada")}>
                    Reactivar
                  </button>
                </li>
              ))}
            </ul>
          )}
          </SettingsGroup>
        </>
      )}

      <SettingsGroup title="Servicios de la app">
        <p className="settings__note">
          Las claves de Google y Discord se cargan desde <SettingsLink section="conexiones">Conexiones</SettingsLink> › Configurar (solo vos, desde esta PC). Cada persona conecta
          sus propias cuentas de Steam y Discord a su perfil.
        </p>
      </SettingsGroup>
    </SettingsPanel>
  );
}
