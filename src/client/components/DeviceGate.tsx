"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { SessionDTO } from "@/shared/types";
import { APP_NAME } from "@/shared/brand";
import { api, errorMessage } from "../api";
import {
  allowFolder,
  chooseFolder,
  deviceSupport,
  onDeviceTrouble,
  rootState,
  startDevice,
  stopDevice,
  pickBrowserFolder,
  type DeviceSupport,
  type RootState,
} from "../device/client";

/**
 * Online, before the app opens: where this account keeps its documents (chosen once), and for
 * «Esta PC» the folder of this computer that holds them, opened by the browser. Everyone else
 * goes straight in.
 */
export function DeviceGate({ session, children }: { session: SessionDTO; children: ReactNode }) {
  if (session.storageMode === "online" && session.storageWhere === null) return <StorageChooser />;
  if (session.storageWhere === "device") return <DeviceFolder userId={session.user.id}>{children}</DeviceFolder>;
  return <NotOnDevice>{children}</NotOnDevice>;
}

/** This browser stops answering from a folder (another account, or one that keeps its documents elsewhere). */
function NotOnDevice({ children }: { children: ReactNode }) {
  useEffect(() => {
    void stopDevice();
  }, []);
  return <>{children}</>;
}

function Screen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="login">
      <div className="login__box" style={{ width: "min(560px, 100%)" }}>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  );
}

function StorageChooser() {
  const [support, setSupport] = useState<DeviceSupport | null>(null);
  const [busy, setBusy] = useState<"device" | "drive" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setSupport(deviceSupport()), []);
  const choose = async (where: "device" | "drive") => {
    setBusy(where);
    setError(null);
    try {
      const r = await api<{ where: string; next: string | null }>("/api/storage-choice", { method: "PUT", json: { where } });
      window.location.assign(r.next ?? window.location.pathname + window.location.search);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };
  const pcOk = !!support && support.worker && (support.folder || support.browser);
  return (
    <Screen title="¿Dónde guardamos tus documentos?">
      <p>Elegí una vez dónde quedan tus carpetas y documentos. La página solo guarda tu cuenta y lo que decidas mostrar en tu perfil.</p>
      {error && <div className="notice notice--error">{error}</div>}
      <div className="choice-group choice-group--stack" style={{ display: "flex", margin: "12px 0" }}>
        <button type="button" className="choice" disabled={!pcOk || !!busy} data-disabled={!pcOk} onClick={() => choose("device")} style={{ textAlign: "left" }}>
          <span className="choice__text">
            <strong>{busy === "device" ? "Preparando…" : "Esta PC"}</strong>
            <small>
              {support && !support.folder && support.browser
                ? "Este navegador no abre carpetas de la PC: tus documentos quedarían guardados dentro del navegador. Para tenerlos como archivos, usá Chrome o Edge."
                : "En una carpeta de tu computadora que elegís vos, como archivos comunes (.docx). Necesita Chrome o Edge. Solo los ves desde esta PC."}
            </small>
          </span>
        </button>
        <button type="button" className="choice" disabled={!!busy} onClick={() => choose("drive")} style={{ textAlign: "left" }}>
          <span className="choice__text">
            <strong>{busy === "drive" ? "Abriendo Google…" : "Google Drive"}</strong>
            <small>En tu Google Drive, en una carpeta «Mi espacio». Los ves desde cualquier computadora o celular. Google te pide permiso solo para los archivos que crea esta app.</small>
          </span>
        </button>
      </div>
      {support && !pcOk && <p style={{ fontSize: 13 }}>Este navegador no permite guardar en la PC. Probá con Chrome o Edge, o elegí Google Drive.</p>}
      <p style={{ fontSize: 13 }}>Lo que muestres en tu perfil (Favoritos y las carpetas que marques) se copia a la página para que otros lo lean.</p>
    </Screen>
  );
}

type Phase = { kind: "checking" } | { kind: "ready" } | { kind: "error"; message: string } | { kind: "root"; at: Exclude<RootState, { state: "ready" }> };

function DeviceFolder({ userId, children }: { userId: string; children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const [support, setSupport] = useState<DeviceSupport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    const s = deviceSupport();
    setSupport(s);
    if (!s.worker) {
      setPhase({ kind: "error", message: `Este navegador no permite guardar documentos en la PC (no tiene service workers). Abrí ${APP_NAME} con Chrome o Edge.` });
      return;
    }
    const state = await rootState(userId);
    if (state.state !== "ready") {
      setPhase({ kind: "root", at: state });
      return;
    }
    try {
      await startDevice(userId);
      setPhase({ kind: "ready" });
    } catch (e) {
      setPhase({ kind: "error", message: errorMessage(e) });
    }
  }, [userId]);

  useEffect(() => {
    void check();
  }, [check]);

  // The folder stopped being usable while the app was open (permission withdrawn, folder moved).
  useEffect(() => onDeviceTrouble(() => void check()), [check]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await check();
    } catch (e) {
      // Closing the system's dialog isn't an error.
      if (!(e instanceof DOMException && e.name === "AbortError")) setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (phase.kind === "ready") return <>{children}</>;
  if (phase.kind === "checking") {
    return (
      <Screen title={APP_NAME}>
        <p>Abriendo tu carpeta…</p>
      </Screen>
    );
  }
  if (phase.kind === "error") {
    return (
      <Screen title="No se pudo abrir tu carpeta">
        <div className="notice notice--error">{phase.message}</div>
        <button type="button" className="btn" onClick={() => window.location.reload()}>Reintentar</button>
      </Screen>
    );
  }
  const at = phase.at;
  if (at.state === "needs-permission") {
    return (
      <Screen title="Abrí tu carpeta «Mi espacio»">
        <p>
          Tus documentos están en <strong>{at.root.label}</strong>, en esta PC. El navegador necesita tu permiso para abrirla cada vez que vuelve a entrar (podés elegir «Permitir en cada visita»
          para que no pregunte más).
        </p>
        {error && <div className="notice notice--error">{error}</div>}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => act(() => allowFolder(at.root))}>
            Abrir mi carpeta
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => act(() => chooseFolder(userId))}>
            Elegir otra carpeta…
          </button>
        </div>
      </Screen>
    );
  }
  // No folder yet in this browser, or it isn't where it was.
  const missing = at.state === "missing";
  return (
    <Screen title={missing ? "No encuentro tu carpeta" : "Elegí la carpeta de tus documentos"}>
      {missing ? (
        <p>
          Tu carpeta <strong>{missing && at.root.label}</strong> ya no está donde estaba (¿se movió, se renombró o se borró?). Elegila de nuevo: tus documentos siguen ahí si la carpeta existe.
        </p>
      ) : (
        <p>
          Tus carpetas y documentos se guardan en tu computadora, en una carpeta «Mi espacio» dentro de la que elijas (por ejemplo, Documentos). Si ya usaste {APP_NAME} en esta PC, elegí esa misma
          carpeta y aparecen tus documentos.
        </p>
      )}
      {error && <div className="notice notice--error">{error}</div>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {support?.folder && (
          <button type="button" className="btn btn--primary" disabled={busy} onClick={() => act(() => chooseFolder(userId))}>
            Elegir carpeta…
          </button>
        )}
        {support?.browser && (
          <button type="button" className={`btn ${support.folder ? "" : "btn--primary"}`} disabled={busy} onClick={() => act(() => pickBrowserFolder(userId))}>
            Guardar dentro de este navegador
          </button>
        )}
      </div>
      {support && !support.folder && (
        <p style={{ fontSize: 13 }}>
          Este navegador no abre carpetas de la PC: se pueden guardar dentro del navegador (no los ves como archivos y se pierden si borrás los datos del sitio). Con Chrome o Edge quedan como archivos
          comunes.
        </p>
      )}
      {support?.folder && <p style={{ fontSize: 13 }}>Si preferís que no se vean como archivos, «Guardar dentro de este navegador» los deja en el almacenamiento privado del navegador.</p>}
    </Screen>
  );
}
