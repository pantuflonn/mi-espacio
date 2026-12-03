"use client";

import { useCallback, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, errorMessage } from "../api";
import { Modal } from "./Modal";
import { useWorkspace } from "./Workspace";

/** A box for a PIN: only numbers, hidden, 4 to 8. */
export function PinInput({
  id,
  value,
  onChange,
  autoFocus,
  label,
}: {
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  label: string;
}) {
  return (
    <label className="field pin-field" htmlFor={id}>
      <span>{label}</span>
      <input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        pattern="[0-9]*"
        maxLength={8}
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 8))}
      />
    </label>
  );
}

interface Pending {
  title: string;
  confirmText: string;
  danger: boolean;
  note?: ReactNode;
  run: (pin: string | undefined) => Promise<void>;
  done: (ok: boolean) => void;
}

/**
 * The important changes (closing the session, deleting the account, changing or removing the PIN)
 * ask for the PIN when the account has one. `confirmWithPin` runs the change right away without a
 * PIN; with one, it opens a small window that asks for it and runs the change from there (a wrong PIN
 * shows there, without closing). It resolves to whether the change was made.
 */
export function usePinConfirm() {
  const { session } = useWorkspace();
  const [pending, setPending] = useState<Pending | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const resolver = useRef<Pending | null>(null);

  const confirmWithPin = useCallback(
    async (
      opts: { title: string; confirmText?: string; danger?: boolean; note?: ReactNode },
      run: (pin: string | undefined) => Promise<void>,
    ): Promise<boolean> => {
      if (!session.pinEnabled) {
        await run(undefined);
        return true;
      }
      return new Promise<boolean>((done) => {
        const p: Pending = { title: opts.title, confirmText: opts.confirmText ?? "Confirmar", danger: !!opts.danger, note: opts.note, run, done };
        resolver.current = p;
        setPin("");
        setProblem(null);
        setBusy(false);
        setPending(p);
      });
    },
    [session.pinEnabled],
  );

  const close = (ok: boolean) => {
    resolver.current?.done(ok);
    resolver.current = null;
    setPending(null);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pending) return;
    if (pin.length < 4) return setProblem("El PIN tiene de 4 a 8 números");
    setBusy(true);
    setProblem(null);
    try {
      await pending.run(pin);
      close(true);
    } catch (err) {
      setProblem(errorMessage(err));
      if (err instanceof ApiError && err.code === "pin_wrong") setPin("");
      setBusy(false);
    }
  };

  const pinDialog: ReactNode = (
    <Modal open={pending !== null} title={pending?.title ?? ""} onClose={() => !busy && close(false)}>
      {pending && (
        <form onSubmit={submit}>
          {pending.note && <div className="settings__note pin-dialog__note">{pending.note}</div>}
          <PinInput id="pin-confirmar" label="Tu PIN" value={pin} onChange={setPin} autoFocus />
          {problem && (
            <div className="notice notice--error" role="alert">
              {problem}
            </div>
          )}
          <div className="modal__foot" style={{ padding: 0, border: 0 }}>
            <button type="button" className="btn" onClick={() => close(false)} disabled={busy}>
              Cancelar
            </button>
            <button type="submit" className={`btn ${pending.danger ? "btn--danger" : "btn--primary"}`} disabled={busy}>
              {busy ? "Procesando…" : pending.confirmText}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );

  return { confirmWithPin, pinDialog };
}
