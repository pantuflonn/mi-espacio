"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { APP_NAME } from "@/shared/brand";
import type { ConnectionDTO } from "@/shared/types";
import { api, errorMessage, formatDate } from "../api";
import { SidebarChoice } from "../components/SidebarChoice";
import { ThemeChoice } from "../components/ThemeChoice";
import { useToast } from "../components/Toasts";
import { useWorkspace } from "../components/Workspace";
import { SettingsGroup, SettingsPanel } from "./SettingsPanel";
import { AdminSection, PrivacySection } from "./SettingsSocial";
import { SocialAccountGroup } from "./SocialAccount";

interface AccountInfo {
  id: string;
  email: string | null;
  createdAt: number;
  lastLoginAt: number | null;
  login: "google" | "none";
  identities: { provider: string; email: string | null; createdAt: number; lastLoginAt: number | null }[];
}

interface SessionRow {
  id: number;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  device: string;
  current: boolean;
}

const STATE_TEXT: Record<ConnectionDTO["state"], string> = {
  connected: "Conectado",
  disconnected: "No conectado",
  error: "Volver a conectar",
  unconfigured: "Falta configurar",
  soon: "Próximamente",
};

/**
 * Ajustes: everything about the account and how the app works, in blocks, from the most personal
 * to the administrator's: Cuenta, Apariencia, Documentos, Privacidad, Seguridad, Servicios
 * conectados and Administración. The profile page keeps only what others see: photo, name, bio
 * and linked accounts.
 */
export function SettingsView() {
  const { session } = useWorkspace();
  const toast = useToast();
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const [connections, setConnections] = useState<ConnectionDTO[] | null>(null);

  const loadSessions = useCallback(async () => {
    const r = await api<{ login: string; sessions: SessionRow[] }>("/api/sessions");
    setSessions(r.sessions);
  }, []);
  useEffect(() => {
    api<AccountInfo>("/api/account").then(setAccount).catch((e) => toast.error(errorMessage(e)));
    api<ConnectionDTO[]>("/api/connections").then(setConnections).catch(() => setConnections([]));
    loadSessions().catch(() => setSessions([]));
  }, [loadSessions, toast]);

  const signedIn = session.login === "google";
  // The desktop app opens directly with the PC's account: no sign-in, but it is the person's account.
  const hasAccount = session.account;
  const local = session.storageMode === "local";
  const drive = connections?.find((c) => c.id === "google-drive");
  const providers = account?.identities.length ? account.identities.map((i) => (i.provider === "google" ? "Google" : i.provider)).join(", ") : "Google";

  return (
    <div className="page settings">
      <h1>Ajustes</h1>
      <p className="page__intro">
        Tu cuenta y cómo funciona la app. Lo que ven los demás (foto, nombre y bio) se cambia desde tu <Link href="/perfil">Perfil</Link>.
      </p>

      <SettingsPanel id="cuenta" title="Cuenta" intro={`Tus datos y cómo entrás a ${APP_NAME}.`}>
        <SettingsGroup>
          <dl className="facts">
            <div>
              <dt>Nombre</dt>
              <dd>{session.profile.displayName}</dd>
            </div>
            <div>
              <dt>Correo electrónico</dt>
              <dd>{account?.email ?? (hasAccount ? session.user.email : "— (sin cuenta: la app se usa solo en esta PC)")}</dd>
            </div>
            <div>
              <dt>Foto</dt>
              <dd>{session.profile.hasOwnAvatar ? "foto propia" : session.profile.avatarUrl ? "foto de la cuenta de Google" : "iniciales (sin foto)"}</dd>
            </div>
            <div>
              <dt>Inicio de sesión</dt>
              <dd>{!hasAccount ? "ninguno (se abre directo en esta PC)" : signedIn ? providers : `${providers} · se abre directo en esta PC`}</dd>
            </div>
            <div>
              <dt>Cuenta creada</dt>
              <dd>{account ? formatDate(account.createdAt) : "…"}</dd>
            </div>
            {account?.lastLoginAt && (
              <div>
                <dt>Último inicio de sesión</dt>
                <dd>{formatDate(account.lastLoginAt)}</dd>
              </div>
            )}
          </dl>
        </SettingsGroup>
        <SocialAccountGroup />
      </SettingsPanel>

      <SettingsPanel id="apariencia" title="Apariencia" intro="Cómo se ve la app. Los cambios se aplican al instante.">
        <SettingsGroup>
          <ThemeChoice />
          <p className="settings__note">El editor de documentos usa el mismo tema.</p>
        </SettingsGroup>
        <SettingsGroup>
          <SidebarChoice />
          <p className="settings__note">Con «Se oculta sola», la barra deja una franja fina en el borde izquierdo: llevá el mouse ahí y aparece; al salir, se esconde.</p>
        </SettingsGroup>
      </SettingsPanel>

      <SettingsPanel id="documentos" title="Documentos" intro="Dónde se guarda lo que escribís y con qué nombre se firma.">
        <SettingsGroup title="Dónde se guardan">
          {local ? (
            <p className="settings__note">
              Tus documentos se guardan en <strong>{session.driveSaveAll ? "esta PC y en Google Drive" : "esta PC"}</strong>.{" "}
              {drive?.state === "connected"
                ? "Podés elegir por documento (menú ⋯ › «Dónde se guarda…») o guardar todos también en Drive desde "
                : "Para guardar también en Google Drive, conectalo en "}
              <Link href="/conexiones">Conexiones</Link>.
            </p>
          ) : session.storageWhere === "device" ? (
            <p className="settings__note">
              Tus documentos se guardan en <strong>esta PC</strong>, en la carpeta que elegiste, como archivos comunes: solo los ves desde esta computadora. La página guarda solo copias de lo
              que mostrás en tu perfil.
            </p>
          ) : (
            <p className="settings__note">Tus documentos se guardan en tu Google Drive, en la carpeta «Mi Espacio de Trabajo».</p>
          )}
        </SettingsGroup>
        {session.pcFolder && (
          <SettingsGroup title="Carpeta en tu PC">
            <p className="settings__note">
              Todos tus documentos también están como archivos comunes en <strong>{session.pcFolder}</strong>, una carpeta por cada carpeta de la app: los
              podés buscar, abrir con Word o copiar desde el Explorador. Lo que cambies ahí aparece en la app, y lo que borres en la app va a la carpeta
              «.papelera» de ahí.
            </p>
            <button
              type="button"
              className="btn btn--small"
              onClick={() => void api("/api/carpeta-pc", { method: "POST" }).catch((e) => toast.error(errorMessage(e)))}
            >
              Abrir carpeta
            </button>
          </SettingsGroup>
        )}
        <SettingsGroup title="Firma en el editor">
          <p className="settings__note">Tu nombre ({session.profile.displayName}) es el que firma los comentarios y cambios en el editor.</p>
        </SettingsGroup>
      </SettingsPanel>

      {hasAccount && <PrivacySection />}

      <SettingsPanel id="seguridad" title="Seguridad" intro={signedIn ? "Dónde tenés la sesión abierta." : "Quién puede abrir la app."}>
        <SettingsGroup title="Sesiones">
          {!signedIn ? (
            <p className="settings__note">
              {hasAccount
                ? "La app se abre directamente con tu cuenta en esta PC, sin pedir que inicies sesión, y solo acepta conexiones de esta misma computadora."
                : "Sin inicio de sesión: la app se abre directamente en esta PC y solo acepta conexiones de esta misma computadora."}
            </p>
          ) : (
            <>
              {!sessions && <p>Cargando…</p>}
              {sessions && (
                <ul className="list">
                  {sessions.map((s) => (
                    <li key={s.id}>
                      <span className="grow">
                        {s.device}
                        {s.current ? " · esta sesión" : ""}
                        <small> · inició {formatDate(s.createdAt)} · última actividad {formatDate(s.lastSeenAt)}</small>
                      </span>
                      {!s.current && (
                        <button
                          type="button"
                          className="btn btn--small"
                          onClick={async () => {
                            await api(`/api/sessions/${s.id}`, { method: "DELETE" }).catch((e) => toast.error(errorMessage(e)));
                            await loadSessions();
                          }}
                        >
                          Cerrar
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <div className="pp-edit__actions">
                {sessions && sessions.length > 1 && (
                  <button
                    type="button"
                    className="btn btn--small"
                    onClick={async () => {
                      const r = await api<{ closed: number }>("/api/sessions/others", { method: "DELETE" });
                      toast.info(`Se cerraron ${r.closed} sesiones`);
                      await loadSessions();
                    }}
                  >
                    Cerrar las demás sesiones
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--small"
                  onClick={async () => {
                    await api("/api/auth/logout", { method: "POST" }).catch(() => undefined);
                    window.location.href = "/login";
                  }}
                >
                  Cerrar sesión
                </button>
              </div>
            </>
          )}
        </SettingsGroup>
      </SettingsPanel>

      <SettingsPanel id="servicios" title="Servicios conectados" intro={`Las cuentas de otros servicios unidas a ${APP_NAME}.`}>
        <SettingsGroup>
          {!connections && <p>Cargando…</p>}
          {connections && (
            <ul className="list services">
              {connections.map((c) => (
                <li key={c.id}>
                  <span className="grow">
                    {c.name}
                    {c.account?.name ? <small> · {c.account.name}</small> : null}
                  </span>
                  <span className="conn__state" data-state={c.state}>{STATE_TEXT[c.state]}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="settings__note">
            Para conectar o desconectar un servicio, ver qué permisos tiene y, en Google, revocar todos los permisos de la app, entrá a{" "}
            <Link href="/conexiones">Conexiones</Link>.
          </p>
        </SettingsGroup>
      </SettingsPanel>

      <AdminSection />
    </div>
  );
}
