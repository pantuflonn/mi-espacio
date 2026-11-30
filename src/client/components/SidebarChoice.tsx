"use client";

import { errorMessage } from "../api";
import { useToast } from "./Toasts";
import { useWorkspace } from "./Workspace";

const OPTIONS: { autoHide: boolean; label: string; hint: string }[] = [
  { autoHide: false, label: "Siempre visible", hint: "Queda fija a la izquierda" },
  { autoHide: true, label: "Se oculta sola", hint: "Aparece al llevar el mouse al borde izquierdo" },
];

/** Barra lateral fija u oculta (como la barra de tareas de Windows): applied at once, saved for the account. */
export function SidebarChoice() {
  const { session, setSidebarAutoHide } = useWorkspace();
  const toast = useToast();
  return (
    <fieldset className="choice-group">
      <legend>Barra lateral</legend>
      {OPTIONS.map((o) => (
        <label key={o.label} className="choice" data-selected={session.sidebarAutoHide === o.autoHide}>
          <input
            type="radio"
            name="barra-lateral"
            value={o.autoHide ? "auto" : "fija"}
            checked={session.sidebarAutoHide === o.autoHide}
            onChange={() => setSidebarAutoHide(o.autoHide).catch((e) => toast.error(`No se pudo guardar: ${errorMessage(e)}`))}
          />
          <span className={`choice__layout choice__layout--${o.autoHide ? "auto" : "fixed"}`} aria-hidden="true" />
          <span className="choice__text">
            <strong>{o.label}</strong>
            <small>{o.hint}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
