"use client";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { APP_NAME } from "@/shared/brand";
import type { SocialStatusDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { usePinConfirm } from "../components/PinDialog";
import { useToast } from "../components/Toasts";
import { useWorkspace } from "../components/Workspace";
import { SettingsGroup } from "./SettingsPanel";

const START = "/api/social/start?returnTo=%2Fajustes";

/**
 * Ajustes › Cuenta › the app's Google account (desktop app). Entering is required to use the app
 * (the entrance, /entrar, asks the first time), so here it shows who entered and lets them close
 * the session; Google opens in the person's browser. The documents stay on this PC either way. It
 * reads its state again when the window gets the focus back from the browser.
 */
export function SocialAccountGroup() {
  const { session } = useWorkspace();
  const params = useSearchParams();
  const toast = useToast();
  const [status, setStatus] = useState<SocialStatusDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const { confirmWithPin, pinDialog } = usePinConfirm();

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
  if (session.guest) {
    return (
      <SettingsGroup title="Modo local">
        <p className="settings__note">
          Estás usando {APP_NAME} sin cuenta: lo que escribís queda en esta PC y no hay parte social (amigos, seguidores ni perfil público). Si entrás con
          Google, tus carpetas y documentos pasan a tu cuenta.
        </p>
        <div className="pp-edit__actions">
          <a className="btn btn--small btn--primary" href="/entrar?cambiar=1">
            Entrar con Google
          </a>
        </div>
      </SettingsGroup>
    );
  }
  const problem = status.error ?? (status.connected ? null : params.get("social_error"));

  const leave = async () => {
    if (status.required && !window.confirm(`¿Cerrar sesión? Para volver a usar ${APP_NAME} vas a tener que entrar con Google de nuevo. Tus documentos siguen en esta PC.`)) return;
    setBusy(true);
    try {
      let after: SocialStatusDTO | null = null;
      const done = await confirmWithPin({ title: "Cerrar sesión", confirmText: "Cerrar sesión" }, async (pin) => {
        after = await api<SocialStatusDTO>("/api/social", { method: "DELETE", json: { pin } });
      });
      const s = after as SocialStatusDTO | null;
      if (!done || !s) return;
      if (s.required) {
        window.location.href = "/entrar";
        return;
      }
      setStatus(s);
      toast.info("Cerraste la sesión");
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsGroup title="Tu cuenta de Google">
      {pinDialog}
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
            . La sesión queda guardada en esta PC: no se cierra al salir de {APP_NAME} ni al reiniciar la computadora. Tus documentos siguen en esta PC; a
            internet va solo tu perfil y lo que muestres en él.
          </p>
          <div className="pp-edit__actions">
            {status.error && (
              <a className="btn btn--small btn--primary" href={START}>
                Volver a entrar
              </a>
            )}
            <button type="button" className="btn btn--small" disabled={busy} onClick={() => void leave()}>
              Cerrar sesión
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
