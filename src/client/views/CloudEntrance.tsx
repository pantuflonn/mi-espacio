"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { APP_NAME } from "@/shared/brand";
import type { AccountChoiceDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { Avatar } from "../components/Profile";

const START = "/api/social/start?returnTo=%2F";

/**
 * «Entrar con Google», the first thing the desktop app shows until the person enters, and «Cambiar
 * de cuenta». Google opens in their browser (it doesn't allow signing in inside apps); this window
 * waits, asking the server every couple of seconds and whenever it gets the focus back, and goes in
 * as soon as it's done. The other accounts of this PC are one click away.
 */
export function CloudEntrance({
  error,
  switching,
  accounts,
  lastSignIn,
}: {
  error: string | null;
  switching: boolean;
  accounts: AccountChoiceDTO[];
  lastSignIn: number;
}) {
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(error);
  const since = useRef(lastSignIn);
  const others = accounts.filter((a) => !a.current);
  const current = accounts.find((a) => a.current);

  const check = useCallback(async () => {
    try {
      const s = await api<{ lastSignIn: number }>("/api/cuentas");
      if (s.lastSignIn > since.current) window.location.replace("/");
    } catch {
      /* the server is restarting or the network is down: next time */
    }
  }, []);

  useEffect(() => {
    if (!waiting) return;
    const again = () => void check();
    window.addEventListener("focus", again);
    const t = setInterval(again, 2000);
    return () => {
      window.removeEventListener("focus", again);
      clearInterval(t);
    };
  }, [waiting, check]);

  const choose = async (a: AccountChoiceDTO) => {
    setBusy(a.id);
    setProblem(null);
    try {
      await api("/api/cuentas", { method: "POST", json: { id: a.id } });
      // An account whose session was closed comes back here to enter with Google.
      window.location.replace("/");
    } catch (err) {
      setProblem(errorMessage(err));
      setBusy(null);
    }
  };

  return (
    <main className="login">
      <div className="login__box entrance">
        <p className="entrance__brand">{APP_NAME}</p>
        <h1>{switching ? "Cambiar de cuenta" : others.length ? "Elegí tu cuenta" : "Entrá con tu cuenta de Google"}</h1>
        {switching ? (
          <p>
            Cada cuenta tiene sus documentos, su perfil y su carpeta en Documentos › {APP_NAME} documentos. La sesión de {current?.email ?? "esta cuenta"} queda
            guardada: podés volver a ella cuando quieras.
          </p>
        ) : (
          <p>
            {APP_NAME} se usa con tu cuenta de Google: así tus amigos te encuentran, te siguen y leen lo que muestres en tu perfil. Tus documentos se guardan
            en esta PC, en Documentos › {APP_NAME} documentos.
          </p>
        )}
        {problem && (
          <div className="notice notice--error" role="alert">
            {problem}
          </div>
        )}
        {others.length > 0 && (
          <ul className="accounts" aria-label="Cuentas en esta PC">
            {others.map((a) => (
              <li key={a.id}>
                <button type="button" className="accounts__item" onClick={() => void choose(a)} disabled={!!busy}>
                  <Avatar profile={{ displayName: a.name, avatarUrl: a.avatarUrl, hasOwnAvatar: false }} size={36} />
                  <span className="accounts__who">
                    <strong>{a.name}</strong>
                    <span>{a.email}</span>
                  </span>
                  <span className="accounts__state">{busy === a.id ? "Entrando…" : a.signedIn ? "Entrar" : "Volver a entrar"}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <a
          className={`btn btn--google ${others.length ? "" : "btn--primary"}`}
          href={START}
          onClick={() => {
            setProblem(null);
            setWaiting(true);
          }}
        >
          {others.length || switching ? "Entrar con otra cuenta de Google" : "Entrar con Google"}
        </a>
        {waiting ? (
          <p className="entrance__wait" role="status">
            Se abrió tu navegador: elegí tu cuenta de Google y, cuando diga que ya podés volver, volvé a esta ventana. {APP_NAME} entra solo.
          </p>
        ) : (
          <p className="entrance__note">
            Se abre en tu navegador. Entrás una sola vez: la sesión queda guardada en esta PC aunque cierres {APP_NAME} o reinicies la computadora, y la
            podés cerrar cuando quieras desde tu perfil o Ajustes › Cuenta.
          </p>
        )}
        {switching && (
          <p className="entrance__back">
            <a href="/">Volver a {current?.name ?? "tu cuenta"}</a>
          </p>
        )}
      </div>
    </main>
  );
}
