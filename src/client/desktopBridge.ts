/**
 * What the desktop app's window lets the page ask (escritorio/preload.js): the state of the updates
 * and «Actualizar ahora». Missing in a browser and in desktop versions before 0.3.9.
 */
export type UpdateStage = "sin-actualizador" | "inactivo" | "buscando" | "al-dia" | "descargando" | "lista" | "instalando" | "error";

export interface UpdateState {
  /** The installed version. */
  version: string;
  estado: UpdateStage;
  /** The new version, when there is one. */
  nueva: string | null;
  /** 0–100 while it downloads. */
  progreso: number | null;
  /** In words, for the person. */
  error: string | null;
  /** When it last checked (ms). */
  revisado: number | null;
  /** «Actualizar ahora» was pressed while it downloaded: installs as soon as it finishes. */
  instalarAlTerminar: boolean;
}

export interface DesktopBridge {
  actualizacion(): Promise<UpdateState | null>;
  buscar(): Promise<UpdateState | null>;
  instalar(): Promise<UpdateState | null>;
  alCambiar(fn: (s: UpdateState) => void): () => void;
}

declare global {
  interface Window {
    miiseikEscritorio?: DesktopBridge;
  }
}

export function desktopBridge(): DesktopBridge | null {
  return typeof window !== "undefined" && window.miiseikEscritorio ? window.miiseikEscritorio : null;
}
