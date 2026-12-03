"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { APP_NAME } from "@/shared/brand";
import type { ConnectionDTO } from "@/shared/types";
import { api, errorMessage, formatDate } from "../api";
import { ConfirmModal, Modal } from "../components/Modal";
import { useToast } from "../components/Toasts";
import { useWorkspace } from "../components/Workspace";

const GROUPS: { id: ConnectionDTO["group"]; title: string }[] = [
  { id: "google", title: "Google" },
  { id: "microsoft", title: "Microsoft" },
  { id: "personal", title: "Servicios personales" },
];

const STATE_TEXT: Record<ConnectionDTO["state"], string> = {
  connected: "Conectado",
  disconnected: "No conectado",
  error: "Hay que volver a conectar",
  unconfigured: "Falta configurar",
  soon: "Próximamente",
};

const JUST_CONNECTED: Record<string, string> = {
  drive: "Google Drive quedó conectado.",
  gmail: "Gmail quedó conectado.",
  discord: "Discord quedó conectado.",
  steam: "Steam quedó conectado.",
};

/**
 * Conexiones: every external service the account can link, with its real state. It lives in
 * Ajustes › Conexiones (`embedded`: no page title, the window has its own).
 */
export function ConnectionsView({ embedded = false }: { embedded?: boolean } = {}) {
  const params = useSearchParams();
  const toast = useToast();
  const { session, updateSession, reloadFolders } = useWorkspace();
  const [list, setList] = useState<ConnectionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConnectionDTO | "google-revoke" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [setup, setSetup] = useState<"google" | "discord" | null>(null);

  const load = useCallback(async () => {
    try {
      const l = await api<ConnectionDTO[]>("/api/connections");
      setList(l);
      setError(null);
      const drive = l.find((c) => c.id === "google-drive");
      const gmail = l.find((c) => c.id === "gmail");
      updateSession({
        drive: { connected: drive?.state === "connected", account: drive?.account?.name ?? null },
        gmail: { connected: gmail?.state === "connected", account: gmail?.account?.name ?? null },
        driveSaveAll: !!drive?.drive?.saveAll && session.storageMode === "local",
      });
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [session.storageMode, updateSession]);
  useEffect(() => {
    void load();
  }, [load]);

  const replace = (c: ConnectionDTO) => setList((l) => l?.map((x) => (x.id === c.id ? c : x)) ?? null);

  const act = async (id: string, work: () => Promise<void>) => {
    setBusy(id);
    try {
      await work();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const connected = params.get("conectado");
  const failed = params.get("error");

  return (
    <div className={embedded ? "connections connections--embedded" : "page connections"}>
      {!embedded && <h1>Conexiones</h1>}
      <p className="page__intro">
        Los servicios externos vinculados a tu cuenta. Cada uno se conecta por separado, con su propio permiso, y lo podés desconectar cuando quieras.
        La app nunca recibe tus contraseñas: los permisos que dan los servicios quedan cifrados en el servidor de la app, nunca en el navegador.
      </p>
      {connected && JUST_CONNECTED[connected] && <div className="notice">{JUST_CONNECTED[connected]}</div>}
      {failed && <div className="notice notice--error">{failed}</div>}
      {error && <div className="notice notice--error">{error}</div>}
      {!list && !error && <p>Cargando…</p>}
      {list &&
        GROUPS.map((g) => (
          <section className="section" key={g.id} aria-labelledby={`grupo-${g.id}`}>
            <h2 id={`grupo-${g.id}`}>{g.title}</h2>
            <div className="conn-list">
              {list
                .filter((c) => c.group === g.id)
                .map((c) => (
                  <ConnectionCard
                    key={c.id}
                    c={c}
                    busy={busy === c.id}
                    onDisconnect={() => setConfirm(c)}
                    onConfigure={() => setSetup(c.group === "google" ? "google" : "discord")}
                    onRefresh={() =>
                      act(c.id, async () => {
                        replace(await api<ConnectionDTO>(`/api/connections/${c.id}/refresh`, { method: "POST" }));
                        toast.info(`${c.name}: datos actualizados`);
                      })
                    }
                    onShowOnProfile={(show) =>
                      act(c.id, async () => {
                        replace(await api<ConnectionDTO>(`/api/connections/${c.id}/profile`, { method: "PUT", json: { show } }));
                      })
                    }
                    onSaveAll={(saveAll) =>
                      act(c.id, async () => {
                        const next = await api<ConnectionDTO>("/api/connections/google-drive/settings", { method: "PUT", json: { saveAll } });
                        replace(next);
                        updateSession({ driveSaveAll: saveAll });
                        toast.info(saveAll ? "Desde ahora cada documento se guarda también en Drive. Copiando los que faltan…" : "Los documentos dejan de copiarse a Drive. Lo que ya estaba en Drive queda ahí.");
                        if (saveAll) setTimeout(() => void load(), 4000);
                      })
                    }
                    onSync={
                      c.id === "google-drive" && c.drive?.primary
                        ? () =>
                            act(c.id, async () => {
                              const r = await api<{ checked: number; renamed: number; removed: number; changed: number; imported: number }>("/api/sync", { method: "POST" });
                              toast.info(`Revisados ${r.checked}: ${r.renamed} renombrados, ${r.removed} borrados en Drive, ${r.changed} modificados fuera de la app, ${r.imported} recuperados.`);
                              await reloadFolders();
                            })
                        : undefined
                    }
                  />
                ))}
            </div>
          </section>
        ))}
      {list && session.storageMode === "local" && list.some((c) => c.group === "google" && c.state === "connected") && (
        <section className="section" aria-labelledby="revocar">
          <h2 id="revocar">Permisos de Google</h2>
          <p className="settings__note">
            Retira en tu cuenta de Google todos los permisos que le diste a esta app (Drive y Gmail). Iniciar sesión con Google sigue funcionando.
          </p>
          <button type="button" className="btn btn--danger" onClick={() => setConfirm("google-revoke")}>Revocar todos los permisos de Google</button>
        </section>
      )}
      <SetupDialog service={setup} onClose={() => setSetup(null)} />
      <ConfirmModal
        open={!!confirm}
        title={confirm === "google-revoke" ? "Revocar permisos de Google" : `Desconectar ${confirm && typeof confirm === "object" ? confirm.name : ""}`}
        confirmText={confirm === "google-revoke" ? "Revocar" : "Desconectar"}
        danger
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          if (confirm === "google-revoke") {
            setList(await api<ConnectionDTO[]>("/api/connections/google/revoke", { method: "POST" }));
            toast.info("Se retiraron los permisos de Google.");
          } else if (confirm) {
            replace(await api<ConnectionDTO>(`/api/connections/${confirm.id}`, { method: "DELETE" }));
            toast.info(`${confirm.name} quedó desconectado.`);
          }
          await load();
        }}
      >
        {confirm === "google-revoke" ? (
          <p>Google dejará de darle acceso a esta app a tu Drive y a tu Gmail. Para volver a usarlos, conectalos otra vez.</p>
        ) : confirm?.id === "google-drive" ? (
          <p>La app deja de copiar documentos a tu Drive. Lo que ya está en Drive queda ahí; en esta PC no se borra nada.</p>
        ) : confirm?.id === "discord" ? (
          <p>Se desvincula tu cuenta de Discord y se le pide a Discord que retire el permiso de la app. Deja de aparecer en tu perfil.</p>
        ) : (
          <p>Se desvincula la cuenta y deja de aparecer en tu perfil.</p>
        )}
      </ConfirmModal>
    </div>
  );
}

function ConnectionCard({
  c,
  busy,
  onDisconnect,
  onConfigure,
  onRefresh,
  onShowOnProfile,
  onSaveAll,
  onSync,
}: {
  c: ConnectionDTO;
  busy: boolean;
  onDisconnect: () => void;
  onConfigure: () => void;
  onRefresh: () => void;
  onShowOnProfile: (show: boolean) => void;
  onSaveAll: (on: boolean) => void;
  onSync?: () => void;
}) {
  const on = c.state === "connected";
  // The app's keys for Google and Discord are loaded only by the administrator.
  const isAdmin = useWorkspace().session.isAdmin;
  return (
    <article className="conn" data-state={c.state} data-testid={`conn-${c.id}`}>
      <header className="conn__head">
        <span className="conn__mark" aria-hidden="true">{c.name.slice(0, 1)}</span>
        <div className="grow">
          <h3 className="conn__name">{c.name}</h3>
          <p className="conn__desc">{c.description}</p>
        </div>
        <span className="conn__state" data-state={c.state}>{STATE_TEXT[c.state]}</span>
      </header>
      {c.account && (
        <div className="conn__account">
          {c.account.avatarUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.account.avatarUrl} alt="" width={28} height={28} referrerPolicy="no-referrer" />
          )}
          <span>
            {c.account.url ? (
              <a href={c.account.url} target="_blank" rel="noopener noreferrer">{c.account.name}</a>
            ) : (
              c.account.name
            )}
            {c.connectedAt ? <small> · desde {formatDate(c.connectedAt)}</small> : null}
          </span>
        </div>
      )}
      {c.error && <div className="notice notice--error">{c.error}</div>}
      {c.state === "unconfigured" && c.setup && <p className="conn__setup">{c.setup}</p>}
      {c.permissions.length > 0 && c.state !== "soon" && (
        <details className="conn__perms">
          <summary>Permisos</summary>
          <ul>
            {c.permissions.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </details>
      )}
      {c.drive && on && !c.drive.primary && (
        <div className="conn__drive">
          <label className="switch">
            <input type="checkbox" checked={c.drive.saveAll} disabled={busy} onChange={(e) => onSaveAll(e.target.checked)} />
            <span>Guardar todos los documentos también en Drive</span>
          </label>
          <p className="settings__note">
            {c.drive.inDrive} en Drive{c.drive.pending ? ` · ${c.drive.pending} copiándose` : ""}
            {c.drive.errors ? ` · ${c.drive.errors} con problemas` : ""}. Cada documento también se puede elegir aparte, desde su menú (⋯) › «Dónde se guarda…».
          </p>
        </div>
      )}
      {c.drive?.primary && on && <p className="settings__note">Tus documentos se guardan en Drive, en la carpeta de la aplicación.</p>}
      {(c.showOnProfile !== undefined && on) && (
        <label className="switch">
          <input type="checkbox" checked={c.showOnProfile} disabled={busy} onChange={(e) => onShowOnProfile(e.target.checked)} />
          <span>Mostrar en mi perfil</span>
        </label>
      )}
      <div className="conn__actions">
        {c.state === "unconfigured" && (c.group === "google" || c.id === "discord") && isAdmin && (
          <button type="button" className="btn btn--primary btn--small" onClick={onConfigure}>Configurar</button>
        )}
        {c.state === "unconfigured" && (c.group === "google" || c.id === "discord") && !isAdmin && (
          <p className="settings__note">Lo configura quien administra {APP_NAME}.</p>
        )}
        {c.state !== "soon" && c.connectUrl && (!on || c.state === "error") && (
          <a className="btn btn--primary btn--small" href={c.connectUrl}>{c.state === "error" ? "Volver a conectar" : "Conectar"}</a>
        )}
        {on && (c.id === "discord" || c.id === "steam") && (
          <button type="button" className="btn btn--small" onClick={onRefresh} disabled={busy}>Actualizar datos</button>
        )}
        {onSync && on && (
          <button type="button" className="btn btn--small" onClick={onSync} disabled={busy}>{busy ? "Sincronizando…" : "Traer cambios hechos en Drive"}</button>
        )}
        {c.canDisconnect && (
          <button type="button" className="btn btn--small" onClick={onDisconnect} disabled={busy}>Desconectar</button>
        )}
      </div>
    </article>
  );
}

interface SetupInfo {
  allowed: boolean;
  reason: string | null;
  redirects: { google: string; discord: string };
}

/**
 * «Configurar» Google or Discord on this PC: the steps to create the app's credentials with your own
 * account, and a form for pasting them. The app saves them and restarts itself to apply them.
 */
function SetupDialog({ service, onClose }: { service: "google" | "discord" | null; onClose: () => void }) {
  const toast = useToast();
  const [info, setInfo] = useState<SetupInfo | null>(null);
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [phase, setPhase] = useState<"form" | "saving" | "restarting" | "manual">("form");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!service) return;
    setClientId("");
    setSecret("");
    setError(null);
    setPhase("form");
    api<SetupInfo>("/api/setup/credentials")
      .then(setInfo)
      .catch((e) => setError(errorMessage(e)));
  }, [service]);

  const redirect = info ? (service === "google" ? info.redirects.google : info.redirects.discord) : "";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setPhase("saving");
    try {
      const before = await api<{ pid: number }>("/api/health").catch(() => null);
      const r = await api<{ restarting: boolean }>("/api/setup/credentials", { method: "PUT", json: { service, clientId, clientSecret: secret } });
      if (!r.restarting) {
        setPhase("manual");
        return;
      }
      setPhase("restarting");
      const deadline = Date.now() + 90_000;
      await new Promise((res) => setTimeout(res, 1500));
      while (Date.now() < deadline) {
        const h = await api<{ pid: number }>("/api/health").catch(() => null);
        if (h && h.pid !== before?.pid) break;
        await new Promise((res) => setTimeout(res, 1000));
      }
      window.location.href = "/conexiones";
    } catch (err) {
      setPhase("form");
      setError(errorMessage(err));
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(redirect);
      toast.info("Dirección copiada");
    } catch {
      toast.error("No se pudo copiar: seleccionala y copiala a mano.");
    }
  };

  const title = service === "google" ? "Configurar Google (Drive y Gmail)" : "Configurar Discord";
  return (
    <Modal
      open={!!service}
      title={title}
      onClose={() => phase !== "saving" && phase !== "restarting" && onClose()}
      footer={
        phase === "form" || phase === "saving" ? (
          <>
            <button type="button" className="btn" onClick={onClose} disabled={phase === "saving"}>Cancelar</button>
            <button type="submit" form="setup-form" className="btn btn--primary" disabled={phase === "saving" || !info?.allowed || !clientId.trim() || !secret.trim()}>
              {phase === "saving" ? "Guardando…" : "Guardar y aplicar"}
            </button>
          </>
        ) : phase === "manual" ? (
          <button type="button" className="btn btn--primary" onClick={onClose}>Entendido</button>
        ) : null
      }
    >
      {phase === "restarting" && <p>Listo. La app se está reiniciando para aplicar las claves; en unos segundos vuelve sola a Conexiones.</p>}
      {phase === "manual" && (
        <p>
          Las claves quedaron guardadas. Para aplicarlas, reiniciá la app: en una terminal, <code>npm run detener</code> y después <code>npm run iniciar</code>.
        </p>
      )}
      {(phase === "form" || phase === "saving") && (
        <>
          {!info && !error && <p>Cargando…</p>}
          {info && !info.allowed && <div className="notice notice--warn">{info.reason}</div>}
          {info?.allowed && (
            <>
              <p className="settings__note" style={{ marginTop: 0 }}>
                {service === "google"
                  ? "Las claves se crean con tu cuenta de Google, en Google Cloud (gratis). Las mismas sirven para Drive y para Gmail. Lleva unos 10 minutos."
                  : "Las claves se crean con tu cuenta de Discord, en el Developer Portal (gratis). Lleva unos 5 minutos."}
              </p>
              {service === "google" ? (
                <ol className="setup-steps">
                  <li>
                    Abrí <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener noreferrer">Google Cloud</a> y creá un proyecto
                    (por ejemplo «{APP_NAME}»).
                  </li>
                  <li>
                    En <a href="https://console.cloud.google.com/apis/library" target="_blank" rel="noopener noreferrer">APIs y servicios › Biblioteca</a>,
                    habilitá <strong>Google Drive API</strong> y <strong>Gmail API</strong>.
                  </li>
                  <li>
                    En <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noopener noreferrer">Google Auth Platform</a>, completá
                    el nombre de la app y tu correo. En <strong>Público</strong> elegí <strong>Externo</strong> y agregate como usuario de prueba (o tocá
                    «Publicar app», así Google no pide reconectar cada 7 días).
                  </li>
                  <li>
                    En <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noopener noreferrer">Clientes</a> tocá{" "}
                    <strong>Crear cliente</strong> › <strong>Aplicación web</strong>. En <strong>URI de redireccionamiento autorizados</strong> agregá
                    exactamente esta dirección:
                    <span className="copy-field">
                      <code>{redirect}</code>
                      <button type="button" className="btn btn--small" onClick={copy}>Copiar</button>
                    </span>
                  </li>
                  <li>Copiá el <strong>ID de cliente</strong> y el <strong>Secreto del cliente</strong> y pegalos acá abajo.</li>
                </ol>
              ) : (
                <ol className="setup-steps">
                  <li>
                    Abrí el <a href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer">Discord Developer Portal</a> y tocá{" "}
                    <strong>New Application</strong> (nombre: «{APP_NAME}»).
                  </li>
                  <li>
                    Entrá a <strong>OAuth2</strong>. Copiá el <strong>Client ID</strong>; tocá <strong>Reset Secret</strong> y copiá el{" "}
                    <strong>Client Secret</strong>.
                  </li>
                  <li>
                    En <strong>Redirects</strong> tocá <strong>Add Redirect</strong>, pegá exactamente esta dirección y tocá <strong>Save Changes</strong>:
                    <span className="copy-field">
                      <code>{redirect}</code>
                      <button type="button" className="btn btn--small" onClick={copy}>Copiar</button>
                    </span>
                  </li>
                  <li>Pegá el Client ID y el Client Secret acá abajo.</li>
                </ol>
              )}
              <form id="setup-form" className="setup-form" onSubmit={submit}>
                <label className="field">
                  <span>{service === "google" ? "ID de cliente" : "Client ID"}</span>
                  <input
                    type="text"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                    placeholder={service === "google" ? "123456789-abc….apps.googleusercontent.com" : "1234567890123456789"}
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <label className="field">
                  <span>{service === "google" ? "Secreto del cliente" : "Client Secret"}</span>
                  <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" spellCheck={false} />
                </label>
                <p className="settings__note">
                  Se guardan solo en esta PC (archivo <code>.env.local</code> de la app) y la app se reinicia sola para usarlas. Después tocá «Conectar».
                </p>
              </form>
            </>
          )}
          {error && <div className="notice notice--error">{error}</div>}
        </>
      )}
    </Modal>
  );
}
