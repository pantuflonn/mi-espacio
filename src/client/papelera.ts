"use client";

import type { SessionDTO } from "@/shared/types";
import { api, errorMessage } from "./api";
import type { ToastAction } from "./components/Toasts";
import { placeOf } from "./components/Workspace";

/**
 * What deleting does, said the same way everywhere: it goes to Ajustes › Papelera (the app's own,
 * not Windows'), from where it comes back to its place. `what` starts the sentence.
 */
export function trashWords(session: SessionDTO, what: string): { confirm: string; done: string; button: string } {
  const place = placeOf(session);
  if (place === "device") {
    return {
      confirm: `${what} va a la papelera de tu carpeta de Mi espacio, en tu PC (.mi-espacio › papelera), de donde lo podés recuperar.`,
      done: "se movió a la papelera de tu carpeta",
      button: "Mover a la papelera",
    };
  }
  const when = session.trashAutoEmpty
    ? " Se borra sola a los 7 días."
    : place === "drive"
      ? " Como está en tu Google Drive, Drive la borra a los 30 días."
      : " Queda ahí hasta que la vacíes.";
  return {
    confirm: `${what} va a la papelera (Ajustes › Papelera), de donde la podés restaurar a su lugar.${when}`,
    done: "se movió a la papelera",
    button: "Mover a la papelera",
  };
}

/** «Deshacer» in the notice after deleting: brings it back from the Papelera. */
export function undoAction(kind: "folder" | "document", id: string, onDone: () => void, onError: (m: string) => void): ToastAction {
  return {
    label: "Deshacer",
    run: () => {
      api("/api/papelera", { method: "POST", json: { action: "restore", kind, id } })
        .then(onDone)
        .catch((e) => onError(errorMessage(e)));
    },
  };
}
