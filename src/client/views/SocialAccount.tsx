"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { APP_NAME } from "@/shared/brand";
import type { SocialStatusDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { useToast } from "../components/Toasts";
import { SettingsGroup } from "./SettingsPanel";

const START = "/api/social/start?returnTo=%2Fajustes";

/**
 * Ajustes › Cuenta › Lo social (desktop app): entering the social side with Google, which opens
 * in the person's browser; the documents stay on this PC either way. It reads its state again
 * when the window gets the focus back from the browser.
 */
export function SocialAccountGroup() {
  const params = useSearchParams();
  const toast = useToast();
  const [status, setStatus] = useState<SocialStatusDTO | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatus(await api<SocialStatusDTO>("/api/social"));
    } catch {
      /* the group just doesn't show */
    }
  }, []);
  useEffect(() => {
    void load();
    const again = () => void load();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [load]);

  if (!status?.enabled) return null;
  const problem = status.error ?? (status.connected ? null : params.get("social_error"));

  const leave = async () => {
    setBusy(true);
    try {
      setStatus(await api<SocialStatusDTO>("/api/social", { method: "DELETE" }));
      toast.info("Saliste de lo social");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup title="Lo social">
      {status.update.required && (
        <div className="notice notice--warn">
          <span className="grow">
            Para usar lo social hay que actualizar {APP_NAME}: tenés la {status.update.version} y hace falta la {status.update.minVersion} o una más nueva. Se
            actualiza sola: cerrala y volvela a abrir.
          </span>
        </div>
      )}
      {problem && (
        <div className="notice notice--error" role="alert">
          <span className="grow">{problem}</span>
        </div>
      )}
      {status.connected ? (
        <>
          <p className="settings__note">
            Entraste con <strong>{status.email}</strong>
            {status.username ? (
              <>
                {" "}
                como <strong>@{status.username}</strong>
              </>
            ) : null}
            . Tus documentos siguen en esta PC: a lo social va solo lo que muestres en tu perfil.
          </p>
          <div className="pp-edit__actions">
            {status.error && (
              <a className="btn btn--small btn--primary" href={START}>
                Volver a entrar
              </a>
            )}
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => void leave()}>
              Salir de lo social
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="settings__note">
            Para que otras personas te encuentren, te sigan y lean lo que muestres en tu perfil, entrá con tu cuenta de Google. Se abre en tu navegador; al
            terminar, volvé a {APP_NAME}. Tus documentos siguen en esta PC.
          </p>
          <div className="pp-edit__actions">
            <a className="btn btn--small btn--primary" href={START}>
              Entrar con Google
            </a>
          </div>
        </>
      )}
    </SettingsGroup>
  );
}
