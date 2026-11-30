"use client";

import type { ThemePref } from "@/shared/types";
import { errorMessage } from "../api";
import { useToast } from "./Toasts";
import { useWorkspace } from "./Workspace";

const THEMES: { value: ThemePref; label: string; hint: string }[] = [
  { value: "light", label: "Claro", hint: "Fondo blanco" },
  { value: "dark", label: "Oscuro", hint: "Fondo oscuro, más descansado de noche" },
  { value: "system", label: "Según el sistema", hint: "Sigue el modo claro u oscuro de Windows" },
];

/** Claro / Oscuro / Según el sistema: applied at once, saved for the account. */
export function ThemeChoice({ name = "tema" }: { name?: string }) {
  const { session, setTheme } = useWorkspace();
  const toast = useToast();
  return (
    <fieldset className="choice-group">
      <legend>Tema</legend>
      {THEMES.map((t) => (
        <label key={t.value} className="choice" data-selected={session.theme === t.value}>
          <input
            type="radio"
            name={name}
            value={t.value}
            checked={session.theme === t.value}
            onChange={() => setTheme(t.value).catch((e) => toast.error(`No se pudo guardar el tema: ${errorMessage(e)}`))}
          />
          <span className={`choice__swatch choice__swatch--${t.value}`} aria-hidden="true" />
          <span className="choice__text">
            <strong>{t.label}</strong>
            <small>{t.hint}</small>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
