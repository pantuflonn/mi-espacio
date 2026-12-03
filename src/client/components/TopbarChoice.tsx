"use client";

import { errorMessage } from "../api";
import { useToast } from "./Toasts";
import { useWorkspace } from "./Workspace";

/**
 * Ajustes › Apariencia: on the profile pages (yours and other people's) the top bar (name, search and
 * photo) can be transparent, so the profile's background covers it too. Everywhere else it stays as
 * it is. Applied at once, saved for the account.
 */
export function TopbarChoice() {
  const { session, setTopbarClear } = useWorkspace();
  const toast = useToast();
  return (
    <div className="set-row">
      <div className="set-row__text">
        <span className="set-row__label" id="barra-superior">Barra superior transparente en el perfil</span>
        <small>En los perfiles, el fondo también cubre la barra de arriba (nombre, búsqueda y foto). En el resto de la app queda igual.</small>
      </div>
      <label className="toggle">
        <input
          type="checkbox"
          role="switch"
          aria-labelledby="barra-superior"
          checked={session.profileTopbarClear}
          onChange={(e) => setTopbarClear(e.target.checked).catch((err) => toast.error(`No se pudo guardar: ${errorMessage(err)}`))}
        />
        <span className="toggle__track" aria-hidden="true" />
      </label>
    </div>
  );
}
