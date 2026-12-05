"use client";

import { useCallback, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

/**
 * Ajustes is a window over the page you are on (like Claude's): it opens with `?ajustes=<sección>`
 * on the current address, so going back closes it and a link can open it at one section. The old
 * pages /ajustes and /conexiones still work: they send to `/?ajustes=cuenta` and `/?ajustes=conexiones`.
 */
export const SETTINGS_PARAM = "ajustes";

export type SettingsSection = "cuenta" | "privacidad" | "seguridad" | "apariencia" | "documentos" | "papelera" | "conexiones" | "administracion" | "acerca";

/** What only makes sense while Ajustes is open (the result of connecting a service): goes away with it. */
export const SETTINGS_TRANSIENT = [SETTINGS_PARAM, "conectado", "error", "social_error"];

/** The address of the current page with Ajustes open at `section`. */
export function settingsHref(pathname: string, params: URLSearchParams | { toString(): string }, section: SettingsSection): string {
  const p = new URLSearchParams(params.toString());
  for (const k of SETTINGS_TRANSIENT) p.delete(k);
  p.set(SETTINGS_PARAM, section);
  return `${pathname}?${p.toString()}`;
}

/** The address of the current page without Ajustes. */
export function withoutSettings(pathname: string, params: URLSearchParams | { toString(): string }): string {
  const p = new URLSearchParams(params.toString());
  for (const k of SETTINGS_TRANSIENT) p.delete(k);
  const qs = p.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

export function useSettingsHref(): (section?: SettingsSection) => string {
  const pathname = usePathname();
  const params = useSearchParams();
  return useCallback((section: SettingsSection = "cuenta") => settingsHref(pathname, params, section), [pathname, params]);
}

/** A link that opens Ajustes at a section, over the page you are on. */
export function SettingsLink({ section, children, className, onClick }: { section: SettingsSection; children: ReactNode; className?: string; onClick?: () => void }) {
  const href = useSettingsHref();
  return (
    <Link href={href(section)} scroll={false} className={className} onClick={onClick}>
      {children}
    </Link>
  );
}
