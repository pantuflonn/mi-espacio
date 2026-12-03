"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/** A button in the notice («Deshacer»); pressing it closes the notice. */
export interface ToastAction {
  label: string;
  run: () => void;
}

interface Toast {
  id: number;
  kind: "info" | "error";
  text: string;
  action?: ToastAction;
}

interface ToastApi {
  info(text: string, action?: ToastAction): void;
  error(text: string): void;
}

const Ctx = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useToast fuera de ToastProvider");
  return ctx;
}

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (kind: Toast["kind"], text: string, action?: ToastAction) => {
      const id = nextId++;
      setToasts((t) => [...t.slice(-4), { id, kind, text, action }]);
      // With a button, a little longer, to have time to press it.
      setTimeout(() => dismiss(id), kind === "error" ? 10_000 : action ? 9000 : 5000);
    },
    [dismiss],
  );
  const api = useMemo<ToastApi>(() => ({ info: (t, a) => push("info", t, a), error: (t) => push("error", t) }), [push]);
  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind === "error" ? "toast--error" : ""}`}>
            <span>{t.text}</span>
            {t.action && (
              <button
                type="button"
                className="toast__action"
                onClick={() => {
                  dismiss(t.id);
                  t.action!.run();
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" onClick={() => dismiss(t.id)} aria-label="Cerrar aviso">
              ×
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
