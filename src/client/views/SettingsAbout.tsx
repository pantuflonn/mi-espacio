"use client";

import { useCallback, useEffect, useState } from "react";
import { APP_NAME } from "@/shared/brand";
import { formatDate } from "../api";
import { ConfirmModal } from "../components/Modal";
import { useWorkspace } from "../components/Workspace";
import { desktopBridge, type UpdateState } from "../desktopBridge";
import { SettingsGroup, SettingsPanel } from "./SettingsPanel";

/**
 * Ajustes › Acerca de: the installed version and whether it's up to date. The app keeps updating by
 * itself as always (downloads in the background, installs when it closes); «Actualizar ahora»
 * doesn't wait for that: it closes, installs and opens again (escritorio/actualizar.js).
 */
export function AboutSection() {
  const { session } = useWorkspace();
  const bridge = desktopBridge();
  const [state, setState] = useState<UpdateState | null>(null);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const off = bridge.alCambiar((s) => alive && setState(s));
    bridge
      .actualizacion()
      .then((s) => alive && s && setState(s))
      .catch(() => alive && setProblem("No se pudo preguntar por las actualizaciones."));
    return () => {
      alive = false;
      off();
    };
  }, [bridge]);

  const run = useCallback(
    async (what: "buscar" | "instalar") => {
      if (!bridge) return;
      setProblem(null);
      try {
        const s = await bridge[what]();
        if (s) setState(s);
      } catch {
        setProblem("No se pudo. Probá de nuevo en un rato.");
      }
    },
    [bridge],
  );

  const version = state?.version || session.appVersion;
  return (
    <SettingsPanel id="acerca" title="Acerca de" intro={`La versión de ${APP_NAME} que tenés y sus actualizaciones.`}>
      <SettingsGroup title="Versión">
        <p className="set-about__version" data-testid="app-version">
          {APP_NAME} {version ?? "(versión de desarrollo)"}
        </p>
      </SettingsGroup>
      <SettingsGroup title="Actualizaciones">
        {!bridge ? (
          <p className="settings__note">
            {session.desktop
              ? "Las actualizaciones se ven desde la ventana de la app."
              : `Estás usando ${APP_NAME} en el navegador. Las actualizaciones son de la app de escritorio.`}
          </p>
        ) : (
          <>
            <UpdateStatus state={state} />
            {problem && (
              <p className="settings__note settings__note--error" role="alert">
                {problem}
              </p>
            )}
            <UpdateButtons state={state} onSearch={() => void run("buscar")} onInstall={() => (state?.estado === "lista" ? setAsking(true) : void run("instalar"))} />
            <p className="settings__note">
              {APP_NAME} se actualiza sola: baja la versión nueva mientras la usás y la instala cuando la cerrás. Con «Actualizar ahora» no hace falta esperar a cerrarla.
            </p>
          </>
        )}
      </SettingsGroup>
      <ConfirmModal
        open={asking}
        title="¿Actualizar ahora?"
        confirmText="Actualizar ahora"
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          setAsking(false);
          await run("instalar");
        }}
      >
        <p style={{ marginTop: 0 }}>
          {APP_NAME} se cierra, instala la versión {state?.nueva ?? "nueva"} y se vuelve a abrir sola. Tarda unos segundos.
        </p>
        <p style={{ marginBottom: 0 }}>Antes de cerrarse termina de guardar lo que estés escribiendo.</p>
      </ConfirmModal>
    </SettingsPanel>
  );
}

function UpdateStatus({ state }: { state: UpdateState | null }) {
  if (!state) return <div className="set-update" data-testid="update-status" data-estado="cargando" />;
  let text: string;
  switch (state.estado) {
    case "sin-actualizador":
      text = "Esta copia no se actualiza sola (es una copia de prueba).";
      break;
    case "inactivo":
      text = "Todavía no se buscaron actualizaciones.";
      break;
    case "buscando":
      text = "Buscando actualizaciones…";
      break;
    case "al-dia":
      text = "Estás al día.";
      break;
    case "descargando":
      text = state.instalarAlTerminar ? `Bajando la versión ${state.nueva ?? "nueva"}… Se instala apenas termine.` : `Hay una versión nueva: ${state.nueva ?? ""}. Bajando…`;
      break;
    case "lista":
      text = `La versión ${state.nueva ?? "nueva"} está lista para instalar.`;
      break;
    case "instalando":
      text = "Cerrando para instalar…";
      break;
    case "error":
      text = state.error ?? "No se pudo buscar la actualización.";
      break;
  }
  return (
    <div className="set-update" data-testid="update-status" data-estado={state.estado}>
      <p className="set-update__text">{text}</p>
      {state.estado === "descargando" && (
        <div className="set-update__bar" role="progressbar" aria-label="Descarga de la actualización" aria-valuemin={0} aria-valuemax={100} aria-valuenow={state.progreso ?? 0}>
          <span style={{ width: `${state.progreso ?? 0}%` }} />
        </div>
      )}
      {state.revisado && ["al-dia", "error", "lista"].includes(state.estado) && <p className="settings__note">Última revisión: {formatDate(state.revisado)}</p>}
    </div>
  );
}

function UpdateButtons({ state, onSearch, onInstall }: { state: UpdateState | null; onSearch: () => void; onInstall: () => void }) {
  const stage = state?.estado;
  if (!state || stage === "sin-actualizador" || stage === "buscando" || stage === "instalando") return null;
  if (stage === "lista" || stage === "descargando") {
    return (
      <div className="set-update__actions">
        <button type="button" className="btn btn--primary btn--small" disabled={stage === "descargando" && state.instalarAlTerminar} onClick={onInstall}>
          Actualizar ahora
        </button>
      </div>
    );
  }
  return (
    <div className="set-update__actions">
      <button type="button" className="btn btn--small" onClick={onSearch}>
        {stage === "error" ? "Buscar de nuevo" : "Buscar actualizaciones"}
      </button>
    </div>
  );
}
