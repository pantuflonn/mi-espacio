"use client";

import { useEffect, useState, type FormEvent } from "react";
import { APP_NAME } from "@/shared/brand";
import { api, errorMessage } from "../api";
import { PinInput } from "../components/PinDialog";
import { Avatar } from "../components/Profile";

const FORGOT = `/api/social/start?returnTo=${encodeURIComponent("/bloqueo?olvide=1")}`;

/** The lock screen: the account's photo and name, the PIN, and a way back if it was forgotten. */
export function PinLock({ name, avatarUrl, canForget, otherAccounts }: { name: string; avatarUrl: string | null; canForget: boolean; otherAccounts: boolean }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [forgot, setForgot] = useState<"ask" | "waiting" | null>(null);

  // After «Entrar con Google» in the browser: once the PIN is gone, in.
  useEffect(() => {
    if (forgot !== "waiting") return;
    const id = window.setInterval(async () => {
      const s = await api<{ enabled: boolean; locked: boolean }>("/api/pin").catch(() => null);
      if (s && !s.locked) window.location.replace("/");
    }, 2000);
    return () => window.clearInterval(id);
  }, [forgot]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (pin.length < 4) return setProblem("El PIN tiene de 4 a 8 números");
    setBusy(true);
    setProblem(null);
    try {
      await api("/api/pin", { method: "POST", json: { pin } });
      window.location.replace("/");
    } catch (err) {
      setProblem(errorMessage(err));
      setPin("");
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <div className="login__box entrance pin-lock">
        <p className="entrance__brand">{APP_NAME}</p>
        <div className="pin-lock__who">
          <Avatar profile={{ displayName: name, avatarUrl, hasOwnAvatar: false }} size={64} />
          <strong>{name}</strong>
        </div>
        <form onSubmit={submit} className="pin-lock__form">
          <PinInput id="pin-entrar" label="Escribí tu PIN" value={pin} onChange={setPin} autoFocus />
          {problem && (
            <div className="notice notice--error" role="alert">
              {problem}
            </div>
          )}
          <button type="submit" className="btn btn--primary" disabled={busy || pin.length < 4}>
            {busy ? "Entrando…" : "Entrar"}
          </button>
        </form>
        {canForget && forgot === null && (
          <p className="entrance__back">
            <button type="button" className="profile__link" onClick={() => setForgot("ask")}>
              ¿Olvidaste tu PIN?
            </button>
          </p>
        )}
        {forgot === "ask" && (
          <div className="pin-lock__forgot">
            <p>Entrá de nuevo con la cuenta de Google de esta cuenta y el PIN se borra. Después, si querés, elegí otro en Ajustes › Seguridad.</p>
            <a className="btn btn--google" href={FORGOT} onClick={() => setForgot("waiting")}>
              Entrar con Google
            </a>
          </div>
        )}
        {forgot === "waiting" && (
          <p className="entrance__wait" role="status">
            Se abrió tu navegador: elegí tu cuenta de Google y, cuando diga que ya podés volver, volvé a esta ventana. {APP_NAME} entra solo.
          </p>
        )}
        {otherAccounts && (
          <p className="entrance__back">
            <a href="/entrar?cambiar=1">Usar otra cuenta</a>
          </p>
        )}
      </div>
    </main>
  );
}
