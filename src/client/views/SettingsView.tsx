"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { APP_NAME } from "@/shared/brand";
import type { SessionDTO, TrashDTO, TrashItemDTO } from "@/shared/types";
import { api, errorMessage, formatDate } from "../api";
import { ConfirmModal, Modal } from "../components/Modal";
import { PinInput, usePinConfirm } from "../components/PinDialog";
import { ThemeChoice } from "../components/ThemeChoice";
import { TopbarChoice, VideosChoice } from "../components/TopbarChoice";
import { useToast } from "../components/Toasts";
import { useWorkspace } from "../components/Workspace";
import { SettingsLink, type SettingsSection } from "../settingsNav";
import { ConnectionsView } from "./ConnectionsView";
import { SettingsGroup, SettingsPanel } from "./SettingsPanel";
import { AboutSection } from "./SettingsAbout";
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

/** Thin line icons, in the text's color (like the rest of the app: no colored icons). */
const ICONS: Record<SettingsSection, ReactNode> = {
  cuenta: (
    <>
      <circle cx="8" cy="5.5" r="2.8" />
      <path d="M2.8 14c.6-2.8 2.7-4.4 5.2-4.4s4.6 1.6 5.2 4.4" />
    </>
  ),
  privacidad: (
    <>
      <path d="M8 1.8 13 3.6v4c0 3.2-2.1 5.6-5 6.6-2.9-1-5-3.4-5-6.6v-4Z" />
      <path d="M5.8 8.1 7.3 9.6l2.9-3" />
    </>
  ),
  seguridad: (
    <>
      <rect x="3.2" y="7" width="9.6" height="7" rx="1.4" />
      <path d="M5.4 7V5a2.6 2.6 0 0 1 5.2 0v2" />
    </>
  ),
  apariencia: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 2a6 6 0 0 0 0 12Z" fill="currentColor" stroke="none" />
    </>
  ),
  documentos: (
    <>
      <path d="M4 1.8h5l3 3v9.4H4Z" />
      <path d="M9 1.8v3h3M6 8.5h4M6 11h4" />
    </>
  ),
  papelera: (
    <>
      <path d="M2.6 4.2h10.8M6.2 4.2V2.6h3.6v1.6" />
      <path d="M3.8 4.2l.7 9.4c.05.6.5 1 1.1 1h4.8c.6 0 1.05-.4 1.1-1l.7-9.4" />
      <path d="M6.6 6.8v5M9.4 6.8v5" />
    </>
  ),
  conexiones: (
    <>
      <path d="M6.6 9.4a2.6 2.6 0 0 0 3.7 0l2.1-2.1a2.6 2.6 0 0 0-3.7-3.7l-.6.6" />
      <path d="M9.4 6.6a2.6 2.6 0 0 0-3.7 0L3.6 8.7a2.6 2.6 0 0 0 3.7 3.7l.6-.6" />
    </>
  ),
  administracion: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.6v2M8 12.4v2M1.6 8h2M12.4 8h2M3.5 3.5l1.4 1.4M11.1 11.1l1.4 1.4M3.5 12.5l1.4-1.4M11.1 4.9l1.4-1.4" />
    </>
  ),
  acerca: (
    <>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 7.2v4" />
      <circle cx="8" cy="5" r=".6" fill="currentColor" stroke="none" />
    </>
  ),
};

interface SectionDef {
  id: SettingsSection;
  label: string;
  /** Words people may look for (Buscar), besides the name. */
  words: string;
  /** Sections of a group go together in the menu, with a line between groups. */
  group: number;
  show(session: SessionDTO): boolean;
}

const SECTIONS: SectionDef[] = [
  { id: "cuenta", label: "Cuenta", words: "perfil nombre correo email foto google inicio de sesion cambiar de cuenta creada eliminar borrar cuenta", group: 1, show: () => true },
  { id: "privacidad", label: "Privacidad", words: "perfil publico privado bloqueos bloqueados seguidores solicitudes quien ve", group: 1, show: (s) => s.account },
  { id: "seguridad", label: "Seguridad", words: "pin bloqueo clave codigo contraseña sesiones cerrar sesion dispositivos", group: 1, show: () => true },
  { id: "apariencia", label: "Apariencia", words: "tema claro oscuro sistema barra superior transparente perfil fondo", group: 2, show: () => true },
  { id: "documentos", label: "Documentos", words: "guardar donde se guardan drive carpeta pc explorador firma editor", group: 2, show: () => true },
  { id: "papelera", label: "Papelera", words: "borrados eliminados recuperar restaurar vaciar tacho basura 7 dias", group: 2, show: (s) => s.storageWhere !== "device" },
  { id: "conexiones", label: "Conexiones", words: "servicios google drive gmail discord steam microsoft permisos conectar desconectar revocar", group: 3, show: () => true },
  { id: "administracion", label: "Administración", words: "admin reportes moderacion suspender cuentas", group: 4, show: (s) => s.isAdmin && !s.guest },
  { id: "acerca", label: "Acerca de", words: "version actualizar actualizacion actualizaciones al dia nueva instalar descargar", group: 5, show: () => true },
];

const plain = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/**
 * Ajustes, as a window over the page you are on (like Claude's): the sections on the left (Cuenta,
 * Privacidad, Seguridad, Apariencia, Documentos, Papelera, Conexiones, Administración, Acerca de) and the chosen one on
 * the right. Closes with ×, Escape or a click outside. What others see on the profile (photo, name,
 * bio) is changed from the profile itself.
 */
export function SettingsDialog({ section, onSection, onClose }: { section: string; onSection: (s: SettingsSection) => void; onClose: () => void }) {
  const { session } = useWorkspace();
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const available = SECTIONS.filter((s) => s.show(session));
  const current = available.find((s) => s.id === section) ?? available[0];
  const q = plain(query.trim());
  const listed = q ? available.filter((s) => plain(`${s.label} ${s.words}`).includes(q)) : available;

  // Escape closes it, unless a window of a section (a confirmation, Configurar…) is open on top.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  // The keyboard starts inside the window, and goes back where it was when it closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    return () => before?.focus?.();
  }, []);
  useEffect(() => {
    content.current?.scrollTo({ top: 0 });
  }, [current.id]);

  let lastGroup = 0;
  return (
    <div
      className="set-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="set-dialog__box" role="dialog" aria-modal="true" aria-labelledby="ajustes-titulo" ref={box} tabIndex={-1} data-testid="ajustes">
        <header className="set-dialog__head">
          <h1 id="ajustes-titulo">Ajustes</h1>
          <button type="button" className="set-dialog__close" aria-label="Cerrar Ajustes" title="Cerrar (Esc)" onClick={onClose}>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
            </svg>
          </button>
        </header>
        <div className="set-dialog__body">
          <nav className="set-nav" aria-label="Secciones de Ajustes">
            <label className="set-nav__search">
              <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                <circle cx="7" cy="7" r="4.6" />
                <path d="m10.4 10.4 3.6 3.6" />
              </svg>
              <span className="visually-hidden">Buscar en Ajustes</span>
              <input
                type="search"
                placeholder="Buscar"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && listed[0]) onSection(listed[0].id);
                  if (e.key === "Escape" && query) {
                    e.preventDefault();
                    setQuery("");
                  }
                }}
              />
            </label>
            {listed.length === 0 && <p className="set-nav__none">Nada con «{query.trim()}»</p>}
            {listed.map((s) => {
              const sep = !q && lastGroup !== 0 && s.group !== lastGroup;
              lastGroup = s.group;
              return (
                <div key={s.id} className={sep ? "set-nav__item set-nav__item--sep" : "set-nav__item"}>
                  <button type="button" aria-current={s.id === current.id ? "page" : undefined} onClick={() => onSection(s.id)}>
                    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                      {ICONS[s.id]}
                    </svg>
                    <span>{s.label}</span>
                  </button>
                </div>
              );
            })}
          </nav>
          <div className="set-dialog__content" ref={content}>
            <SectionBody section={current.id} />
          </div>
        </div>
      </div>
    </div>
  );
}

function SectionBody({ section }: { section: SettingsSection }) {
  switch (section) {
    case "cuenta":
      return <AccountSection />;
    case "privacidad":
      return <PrivacySection />;
    case "seguridad":
      return <SecuritySection />;
    case "apariencia":
      return <AppearanceSection />;
    case "documentos":
      return <DocumentsSection />;
    case "papelera":
      return <TrashSection />;
    case "conexiones":
      return (
        <SettingsPanel id="conexiones" title="Conexiones">
          <ConnectionsView embedded />
        </SettingsPanel>
      );
    case "administracion":
      return <AdminSection />;
    case "acerca":
      return <AboutSection />;
  }
}

function AccountSection() {
  const { session } = useWorkspace();
  const toast = useToast();
  const [account, setAccount] = useState<AccountInfo | null>(null);
  useEffect(() => {
    api<AccountInfo>("/api/account").then(setAccount).catch((e) => toast.error(errorMessage(e)));
  }, [toast]);
  const signedIn = session.login === "google";
  // The desktop app opens directly with the PC's account: no sign-in, but it is the person's account.
  const hasAccount = session.account;
  const providers = account?.identities.length ? account.identities.map((i) => (i.provider === "google" ? "Google" : i.provider)).join(", ") : "Google";
  return (
    <SettingsPanel
      id="cuenta"
      title="Cuenta"
      intro={
        <>
          Tus datos y cómo entrás a {APP_NAME}. Lo que ven los demás (foto, nombre y bio) se cambia desde tu <Link href="/perfil">Perfil</Link>.
        </>
      }
    >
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
      {session.desktop && session.cloud.required && session.cloud.connected && (
        <SettingsGroup title="Cambiar de cuenta">
          <div className="set-row">
            <div className="set-row__text">
              <span className="set-row__label">Usar otra cuenta de Google</span>
              <small>Cada cuenta tiene sus documentos y su perfil. La sesión de esta queda guardada y podés volver cuando quieras.</small>
            </div>
            <a href="/entrar?cambiar=1" className="btn btn--small">
              Cambiar de cuenta
            </a>
          </div>
        </SettingsGroup>
      )}
      {session.cloud.connected && <DeleteAccountGroup />}
    </SettingsPanel>
  );
}

/**
 * «Eliminar cuenta»: the account on the internet goes (profile, followers, what it shows, comments);
 * this PC's documents stay. Asked twice: the window, then typing ELIMINAR (and the PIN, if any).
 */
function DeleteAccountGroup() {
  const { session } = useWorkspace();
  const toast = useToast();
  const [step, setStep] = useState<0 | 1 | 2>(0);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [pin, setPin] = useState("");
  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/account", { method: "DELETE", json: { confirm: "ELIMINAR", pin: session.pinEnabled ? pin : undefined } });
      toast.info("Tu cuenta se eliminó");
      window.location.href = session.cloud.required ? "/entrar" : "/";
    } catch (e) {
      setProblem(errorMessage(e));
      setPin("");
      setBusy(false);
    }
  };
  return (
    <SettingsGroup title="Eliminar cuenta">
      <div className="set-row set-row--danger">
        <div className="set-row__text">
          <span className="set-row__label">Eliminar tu cuenta de {APP_NAME}</span>
          <small>Se borra tu perfil en internet. Tus documentos quedan en esta PC.</small>
        </div>
        <button type="button" className="btn btn--small btn--danger" onClick={() => setStep(1)}>
          Eliminar cuenta…
        </button>
      </div>
      <ConfirmModal open={step === 1} title="¿Eliminar tu cuenta?" confirmText="Sí, seguir" danger onClose={() => setStep((s) => (s === 1 ? 0 : s))} onConfirm={() => { setTyped(""); setPin(""); setProblem(null); setStep(2); }}>
        <p style={{ marginTop: 0 }}>Se borra para siempre, de internet:</p>
        <ul className="pin-dialog__list">
          <li>tu perfil (@{session.username}, foto, banner, fondo y bio),</li>
          <li>tus seguidores, a quién seguís, solicitudes y bloqueos,</li>
          <li>lo que mostrás en tu perfil (Favoritos y carpetas) y tus comentarios.</li>
        </ul>
        <p>
          <strong>Tus documentos no se tocan:</strong> siguen en esta PC, en Documentos › {APP_NAME} documentos y en la app. Si después volvés a entrar con la
          misma cuenta de Google, empezás con un perfil nuevo, vacío.
        </p>
      </ConfirmModal>
      <Modal open={step === 2} title="Confirmá que querés eliminarla" onClose={() => !busy && setStep(0)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim().toUpperCase() === "ELIMINAR") void remove();
          }}
        >
          <label className="field">
            <span>
              Escribí <strong>ELIMINAR</strong> para confirmar
            </span>
            <input type="text" value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus autoComplete="off" />
          </label>
          {session.pinEnabled && <PinInput id="pin-eliminar" label="Tu PIN" value={pin} onChange={setPin} />}
          {problem && (
            <div className="notice notice--error" role="alert">
              {problem}
            </div>
          )}
          <div className="modal__foot" style={{ padding: 0, border: 0 }}>
            <button type="button" className="btn" onClick={() => setStep(0)} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className="btn btn--danger" disabled={busy || typed.trim().toUpperCase() !== "ELIMINAR" || (session.pinEnabled && pin.length < 4)}>
              {busy ? "Eliminando…" : "Eliminar mi cuenta"}
            </button>
          </div>
        </form>
      </Modal>
    </SettingsGroup>
  );
}

function AppearanceSection() {
  return (
    <SettingsPanel id="apariencia" title="Apariencia" intro="Cómo se ve la app. Los cambios se aplican al instante.">
      <SettingsGroup>
        <ThemeChoice />
        <p className="settings__note">El editor de documentos usa el mismo tema.</p>
      </SettingsGroup>
      <SettingsGroup title="Perfil">
        <TopbarChoice />
        <VideosChoice />
      </SettingsGroup>
    </SettingsPanel>
  );
}

function DocumentsSection() {
  const { session } = useWorkspace();
  const toast = useToast();
  const [driveOn, setDriveOn] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ id: string; state: string }[]>("/api/connections")
      .then((l) => setDriveOn(l.find((c) => c.id === "google-drive")?.state === "connected"))
      .catch(() => setDriveOn(false));
  }, []);
  const local = session.storageMode === "local";
  return (
    <SettingsPanel id="documentos" title="Documentos" intro="Dónde se guarda lo que escribís y con qué nombre se firma.">
      <SettingsGroup title="Dónde se guardan">
        {local ? (
          <p className="settings__note">
            Tus documentos se guardan en <strong>{session.driveSaveAll ? "esta PC y en Google Drive" : "esta PC"}</strong>.{" "}
            {driveOn
              ? "Podés elegir por documento (menú ⋯ › «Dónde se guarda…») o guardar todos también en Drive desde "
              : "Para guardar también en Google Drive, conectalo en "}
            <SettingsLink section="conexiones">Conexiones</SettingsLink>.
          </p>
        ) : session.storageWhere === "device" ? (
          <p className="settings__note">
            Tus documentos se guardan en <strong>esta PC</strong>, en la carpeta que elegiste, como archivos comunes: solo los ves desde esta computadora. La página guarda solo copias de lo que
            mostrás en tu perfil.
          </p>
        ) : (
          <p className="settings__note">Tus documentos se guardan en tu Google Drive, en la carpeta «Mi Espacio de Trabajo».</p>
        )}
      </SettingsGroup>
      {session.pcFolder && (
        <SettingsGroup title="Carpeta en tu PC">
          <p className="settings__note">
            Todos tus documentos también están como archivos comunes en <strong>{session.pcFolder}</strong>, una carpeta por cada carpeta de la app: los podés
            buscar, abrir con Word o copiar desde el Explorador. Lo que cambies ahí aparece en la app, y lo que borres en la app va a la carpeta «.papelera» de ahí.
          </p>
          <button type="button" className="btn btn--small" onClick={() => void api("/api/carpeta-pc", { method: "POST" }).catch((e) => toast.error(errorMessage(e)))}>
            Abrir carpeta
          </button>
        </SettingsGroup>
      )}
      <SettingsGroup title="Firma en el editor">
        <p className="settings__note">Tu nombre ({session.profile.displayName}) es el que firma los comentarios y cambios en el editor.</p>
      </SettingsGroup>
    </SettingsPanel>
  );
}

function SecuritySection() {
  const { session } = useWorkspace();
  const toast = useToast();
  const [sessions, setSessions] = useState<SessionRow[] | null>(null);
  const loadSessions = useCallback(async () => {
    const r = await api<{ login: string; sessions: SessionRow[] }>("/api/sessions");
    setSessions(r.sessions);
  }, []);
  useEffect(() => {
    loadSessions().catch(() => setSessions([]));
  }, [loadSessions]);
  const signedIn = session.login === "google";
  const hasAccount = session.account;
  return (
    <SettingsPanel id="seguridad" title="Seguridad" intro={signedIn ? "Dónde tenés la sesión abierta." : `Quién puede abrir ${APP_NAME} en esta PC.`}>
      {session.pinAvailable && <PinGroup />}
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
  );
}

/**
 * Ajustes › Seguridad › PIN: off until turned on here. 4 to 8 numbers; asked when the app opens and
 * before the important changes. Turning it off or changing it asks for the current one.
 */
function PinGroup() {
  const { session, updateSession } = useWorkspace();
  const toast = useToast();
  const { confirmWithPin, pinDialog } = usePinConfirm();
  // "set": choose one (turning it on, or after confirming the current one to change it).
  const [choosing, setChoosing] = useState<{ current?: string } | null>(null);
  const [first, setFirst] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const on = session.pinEnabled;

  const startChoosing = (current?: string) => {
    setFirst("");
    setAgain("");
    setProblem(null);
    setBusy(false);
    setChoosing({ current });
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!choosing) return;
    if (!/^\d{4,8}$/.test(first)) return setProblem("El PIN tiene que tener de 4 a 8 números");
    if (first !== again) return setProblem("Los dos PIN no coinciden");
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/pin", { method: "PUT", json: { pin: first, current: choosing.current } });
      updateSession({ pinEnabled: true });
      setChoosing(null);
      toast.info(on ? "PIN cambiado" : "PIN activado");
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(false);
    }
  };
  const turnOff = async () => {
    try {
      const done = await confirmWithPin({ title: "Quitar el PIN", confirmText: "Quitar PIN", note: `${APP_NAME} va a abrir sin pedir PIN.` }, async (pin) => {
        await api("/api/pin", { method: "DELETE", json: { current: pin } });
      });
      if (done) {
        updateSession({ pinEnabled: false });
        toast.info("PIN desactivado");
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  // To change it: first the current one (checked by the server when saving the new one).
  const [askingCurrent, setAskingCurrent] = useState(false);
  const [current, setCurrent] = useState("");

  return (
    <SettingsGroup title="PIN">
      {pinDialog}
      <div className="set-row">
        <div className="set-row__text">
          <span className="set-row__label" id="pin-switch">Pedir un PIN</span>
          <small>
            {APP_NAME} lo pide cada vez que se abre y antes de los cambios importantes: cambiar o quitar el PIN, cerrar sesión y eliminar la cuenta.
          </small>
        </div>
        <label className="toggle">
          <input
            type="checkbox"
            role="switch"
            aria-labelledby="pin-switch"
            checked={on}
            onChange={() => (on ? void turnOff() : startChoosing())}
          />
          <span className="toggle__track" aria-hidden="true" />
        </label>
      </div>
      {on && (
        <div className="pp-edit__actions">
          <button
            type="button"
            className="btn btn--small"
            onClick={() => {
              setCurrent("");
              setProblem(null);
              setAskingCurrent(true);
            }}
          >
            Cambiar PIN
          </button>
        </div>
      )}
      <p className="settings__note">
        Sirve para que otra persona que use esta PC no entre a tu {APP_NAME}. Si te lo olvidás, en la pantalla del PIN elegí «¿Olvidaste tu PIN?» y volvé a
        entrar con tu cuenta de Google: el PIN se borra.
      </p>
      <Modal open={askingCurrent} title="Cambiar PIN" onClose={() => setAskingCurrent(false)}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (current.length < 4) return setProblem("El PIN tiene de 4 a 8 números");
            setAskingCurrent(false);
            startChoosing(current);
          }}
        >
          <PinInput id="pin-actual" label="Tu PIN actual" value={current} onChange={setCurrent} autoFocus />
          {problem && askingCurrent && (
            <div className="notice notice--error" role="alert">
              {problem}
            </div>
          )}
          <div className="modal__foot" style={{ padding: 0, border: 0 }}>
            <button type="button" className="btn" onClick={() => setAskingCurrent(false)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn--primary" disabled={current.length < 4}>
              Seguir
            </button>
          </div>
        </form>
      </Modal>
      <Modal open={choosing !== null} title={on ? "Elegí tu nuevo PIN" : "Elegí un PIN"} onClose={() => !busy && setChoosing(null)}>
        <form onSubmit={save}>
          <p className="settings__note" style={{ marginTop: 0 }}>
            De 4 a 8 números. Anotalo en un lugar seguro.
          </p>
          <PinInput id="pin-nuevo" label="PIN" value={first} onChange={setFirst} autoFocus />
          <PinInput id="pin-repetir" label="Repetí el PIN" value={again} onChange={setAgain} />
          {problem && (
            <div className="notice notice--error" role="alert">
              {problem}
            </div>
          )}
          <div className="modal__foot" style={{ padding: 0, border: 0 }}>
            <button type="button" className="btn" onClick={() => setChoosing(null)} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className="btn btn--primary" disabled={busy || first.length < 4 || again.length < 4}>
              {busy ? "Guardando…" : on ? "Cambiar PIN" : "Activar PIN"}
            </button>
          </div>
        </form>
      </Modal>
    </SettingsGroup>
  );
}

/**
 * Ajustes › Papelera: what was deleted, to put back where it was or delete for good. With «Vaciar
 * sola» on, what has been here more than 7 days goes by itself (off until turned on).
 */
function TrashSection() {
  const { reloadFolders, updateSession } = useWorkspace();
  const toast = useToast();
  const [trash, setTrash] = useState<TrashDTO | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ item: TrashItemDTO } | "all" | null>(null);
  const load = useCallback(async () => {
    try {
      setTrash(await api<TrashDTO>("/api/papelera"));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }, [toast]);
  useEffect(() => {
    void load();
  }, [load]);

  const label = (it: TrashItemDTO) => (it.kind === "document" ? `${it.name}.${it.ext}` : it.name);
  const restore = async (it: TrashItemDTO) => {
    setBusy(`${it.kind}:${it.id}`);
    try {
      const r = await api<{ folderId: string | null; alsoRestored: string[] }>("/api/papelera", { method: "POST", json: { action: "restore", kind: it.kind, id: it.id } });
      const also = r.alsoRestored.length ? ` (también volvió ${r.alsoRestored.length === 1 ? "la carpeta" : "las carpetas"} «${r.alsoRestored.join("», «")}», donde estaba)` : "";
      toast.info(`«${label(it)}» volvió a ${it.place ? `«${it.place}»` : "Inicio"}${also}`);
      void reloadFolders();
      await load();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const setAuto = async (on: boolean) => {
    setTrash((t) => (t ? { ...t, autoEmpty: on } : t));
    try {
      setTrash(await api<TrashDTO>("/api/papelera", { method: "PUT", json: { autoEmpty: on } }));
      updateSession({ trashAutoEmpty: on });
      toast.info(on ? "La papelera se va a vaciar sola: lo que tenga más de 7 días se borra" : "La papelera ya no se vacía sola");
    } catch (e) {
      setTrash((t) => (t ? { ...t, autoEmpty: !on } : t));
      toast.error(errorMessage(e));
    }
  };

  const items = trash?.items ?? [];
  return (
    <SettingsPanel id="papelera" title="Papelera" intro={`Lo que borrás en ${APP_NAME} queda acá, no en la papelera de Windows. Restauralo y vuelve a su lugar.`}>
      <SettingsGroup title="Vaciar sola">
        <div className="set-row">
          <div className="set-row__text">
            <span className="set-row__label" id="papelera-sola">Borrar lo que tenga más de {trash?.days ?? 7} días</span>
            <small>Apagado: lo borrado queda acá hasta que vos lo elimines (de a uno o con «Vaciar papelera»).</small>
          </div>
          <label className="toggle">
            <input type="checkbox" role="switch" aria-labelledby="papelera-sola" checked={!!trash?.autoEmpty} disabled={!trash} onChange={(e) => void setAuto(e.target.checked)} />
            <span className="toggle__track" aria-hidden="true" />
          </label>
        </div>
      </SettingsGroup>
      <SettingsGroup title={`En la papelera${items.length ? ` (${items.length})` : ""}`}>
        {!trash && <p>Cargando…</p>}
        {trash && items.length === 0 && <p className="settings__note">La papelera está vacía.</p>}
        {items.length > 0 && (
          <ul className="trash-list" data-testid="papelera">
            {items.map((it) => (
              <li key={`${it.kind}:${it.id}`} className="trash-item">
                <span className="trash-item__icon" aria-hidden="true">
                  {it.kind === "folder" ? (
                    <svg viewBox="0 0 16 16" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round">
                      <path d="M1.8 4.2c0-.6.4-1 1-1h3.4l1.4 1.5h5.6c.6 0 1 .4 1 1v6.9c0 .6-.4 1-1 1H2.8c-.6 0-1-.4-1-1Z" />
                    </svg>
                  ) : (
                    `.${it.ext}`
                  )}
                </span>
                <span className="trash-item__text">
                  <strong>{label(it)}</strong>
                  <small>
                    {it.kind === "folder"
                      ? `Carpeta${it.folders || it.documents ? ` con ${[it.folders ? `${it.folders} carpeta${it.folders === 1 ? "" : "s"}` : "", `${it.documents ?? 0} documento${it.documents === 1 ? "" : "s"}`].filter(Boolean).join(" y ")}` : ""} · `
                      : ""}
                    estaba en {it.place ? `«${it.place}»` : "Inicio"} · borrado {formatDate(it.deletedAt)}
                    {it.expiresAt ? ` · se borra ${formatDate(it.expiresAt)}` : ""}
                  </small>
                </span>
                <span className="trash-item__actions">
                  <button type="button" className="btn btn--small" disabled={busy !== null} onClick={() => void restore(it)}>
                    {busy === `${it.kind}:${it.id}` ? "Restaurando…" : "Restaurar"}
                  </button>
                  <button type="button" className="btn btn--small btn--danger" disabled={busy !== null} onClick={() => setConfirm({ item: it })}>
                    Eliminar para siempre
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {items.length > 0 && (
          <div className="pp-edit__actions">
            <button type="button" className="btn btn--small btn--danger" disabled={busy !== null} onClick={() => setConfirm("all")}>
              Vaciar papelera
            </button>
          </div>
        )}
      </SettingsGroup>
      <ConfirmModal
        open={confirm !== null}
        title={confirm === "all" ? "¿Vaciar la papelera?" : "¿Eliminar para siempre?"}
        confirmText={confirm === "all" ? "Vaciar papelera" : "Eliminar para siempre"}
        danger
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          if (confirm === "all") {
            setTrash(await api<TrashDTO>("/api/papelera", { method: "DELETE" }));
            toast.info("La papelera quedó vacía");
          } else if (confirm) {
            setTrash(await api<TrashDTO>("/api/papelera", { method: "POST", json: { action: "purge", kind: confirm.item.kind, id: confirm.item.id } }));
            toast.info(`«${label(confirm.item)}» se eliminó para siempre`);
          }
        }}
      >
        {confirm === "all"
          ? `Se borran para siempre ${items.length === 1 ? "la cosa que hay" : `las ${items.length} cosas que hay`} en la papelera, con su historial de versiones. No se puede deshacer.`
          : confirm
            ? `«${label(confirm.item)}»${confirm.item.kind === "folder" ? " y todo lo que tiene adentro" : ""} se borra para siempre, con su historial de versiones. No se puede deshacer.`
            : null}
      </ConfirmModal>
    </SettingsPanel>
  );
}
