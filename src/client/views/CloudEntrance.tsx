"use client";

import { useCallback, useEffect, useState } from "react";
import { APP_NAME } from "@/shared/brand";
import type { SocialStatusDTO } from "@/shared/types";
import { api } from "../api";

const START = "/api/social/start?returnTo=%2F";

/**
 * «Entrar con Google», the first thing the desktop app shows until the person enters. Google opens
 * in their browser (it doesn't allow signing in inside apps); this window waits, asking the server
 * every couple of seconds and whenever it gets the focus back, and goes in as soon as it's done.
 */
export function CloudEntrance({ error }: { error: string | null }) {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(error);

  const check = useCallback(async () => {
    try {
      const s = await api<SocialStatusDTO>("/api/social");
      if (s.connected && !s.error) window.location.replace("/");
    } catch {
      /* the server is restarting or the network is down: next time */
    }
  }, []);

  useEffect(() => {
    const again = () => void check();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [check]);

  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => void check(), 2000);
    return () => clearInterval(t);
  }, [waiting, check]);

  return (
    <main className="login">
      <div className="login__box entrance">
        <p className="entrance__brand">{APP_NAME}</p>
        <h1>Entrá con tu cuenta de Google</h1>
        <p>
          {APP_NAME} se usa con tu cuenta de Google: así tus amigos te encuentran, te siguen y leen lo que muestres en tu perfil. Tus documentos se guardan
          en esta PC.
        </p>
        {problem && (
          <div className="notice notice--error" role="alert">
            {problem}
          </div>
        )}
        <a
          className="btn btn--primary btn--google"
          href={START}
          onClick={() => {
            setProblem(null);
            setWaiting(true);
          }}
        >
          Entrar con Google
        </a>
        {waiting ? (
          <p className="entrance__wait" role="status">
            Se abrió tu navegador: elegí tu cuenta de Google y, cuando diga que ya podés volver, volvé a esta ventana. {APP_NAME} entra solo.
          </p>
        ) : (
          <p className="entrance__note">
            Se abre en tu navegador. Entrás una sola vez: la sesión queda guardada en esta PC aunque cierres {APP_NAME} o reinicies la computadora, y la
            podés cerrar cuando quieras desde Ajustes › Cuenta.
          </p>
        )}
      </div>
    </main>
  );
}
