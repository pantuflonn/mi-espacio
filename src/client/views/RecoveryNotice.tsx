"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { formatDate, formatSize } from "../api";
import { listPendingEntries, sync, useSyncStates } from "../editor/sync";
import type { OutboxEntry } from "../editor/outbox";
import { storageName, useWorkspace } from "../components/Workspace";

/**
 * Changes kept in this browser that are not in Google Drive yet (a closed tab, no connection, an
 * error). They upload by themselves; this lists them so nothing is silently stuck.
 */
export function RecoveryNotice() {
  const states = useSyncStates();
  const where = storageName(useWorkspace().session);
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  useEffect(() => {
    listPendingEntries()
      .then(setEntries)
      .catch(() => setEntries([]));
  }, [states]);
  const conflicts = Object.entries(states).filter(([, s]) => s.status === "conflict");
  if (entries.length === 0 && conflicts.length === 0) return null;
  return (
    <>
      {conflicts.map(([docId, s]) => (
        <div key={docId} className="notice notice--warn">
          <span className="grow">{s.message}</span>
          <button className="btn btn--small" type="button" onClick={() => sync.forget(docId)}>Entendido</button>
        </div>
      ))}
      {entries.length > 0 && (
        <div className="notice notice--warn" role="status">
          <div className="grow">
            <strong>Cambios guardados en este navegador, pendientes de guardar en {where}</strong>
            <ul className="list" style={{ marginTop: 8, background: "var(--bg)" }}>
              {entries.map((e) => {
                const st = states[e.docId];
                return (
                  <li key={e.docId}>
                    <span className="grow">
                      <Link href={`/documento/${e.docId}`}>{e.fileName}</Link> · {formatSize(e.bytes.byteLength)} · guardado {formatDate(e.savedAt)}
                      <br />
                      <small style={{ color: "var(--fg-muted)" }}>{st?.message ?? e.lastError ?? "Esperando para subir…"}</small>
                    </span>
                    <button className="btn btn--small" type="button" onClick={() => sync.kick(e.docId)}>Reintentar</button>
                    <button
                      className="btn btn--small"
                      type="button"
                      onClick={() => {
                        const url = URL.createObjectURL(new Blob([e.bytes]));
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = e.fileName;
                        a.click();
                        setTimeout(() => URL.revokeObjectURL(url), 60_000);
                      }}
                    >
                      Descargar copia
                    </button>
                    <button
                      className="btn btn--small btn--danger"
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(`¿Descartar los cambios pendientes de “${e.fileName}”? No se van a guardar en ${where}. Descargá una copia antes si la necesitás.`)) return;
                        await sync.discard(e.docId);
                        setEntries((x) => x.filter((y) => y.docId !== e.docId));
                      }}
                    >
                      Descartar
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}
