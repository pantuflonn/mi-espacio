"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { SettingsLink } from "../settingsNav";
import type { DocumentDTO, FolderDTO, RevisionDTO, StorageChoice } from "@/shared/types";
import { api, errorMessage, formatDate, formatSize } from "../api";
import { Modal } from "./Modal";
import { useToast } from "./Toasts";
import { useWorkspace } from "./Workspace";

export function MoveDialog({ doc, open, onClose, onMoved }: { doc: DocumentDTO; open: boolean; onClose: () => void; onMoved: (d: DocumentDTO) => void }) {
  const { reloadFolders } = useWorkspace();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Every folder, also those inside others («Facultad › Cálculos»).
  const [folders, setFolders] = useState<FolderDTO[] | null>(null);
  useEffect(() => {
    if (open) {
      setTarget("");
      setError(null);
      setBusy(false);
      setFolders(null);
      api<{ folders: FolderDTO[] }>("/api/folders?all=1")
        .then((r) => setFolders(r.folders))
        .catch((e) => {
          setFolders([]);
          setError(errorMessage(e));
        });
    }
  }, [open]);
  const options = (folders ?? []).filter((f) => f.id !== doc.folderId);
  return (
    <Modal
      open={open}
      title={`Mover “${doc.fileName}”`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancelar</button>
          <button
            className="btn btn--primary"
            type="button"
            disabled={!target || busy}
            onClick={async () => {
              setBusy(true);
              try {
                const moved = await api<DocumentDTO>(`/api/documents/${doc.id}`, { method: "PATCH", json: { folderId: target } });
                await reloadFolders();
                onMoved(moved);
                onClose();
              } catch (e) {
                setError(errorMessage(e));
                setBusy(false);
              }
            }}
          >
            {busy ? "Moviendo…" : "Mover"}
          </button>
        </>
      }
    >
      {folders === null ? (
        <p>Cargando carpetas…</p>
      ) : options.length === 0 ? (
        <p>No hay otras carpetas. Creá una desde Inicio.</p>
      ) : (
        <label className="field">
          <span>Carpeta de destino</span>
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Elegí una carpeta…</option>
            {options.map((f) => (
              <option key={f.id} value={f.id}>{f.pathName ?? f.name}</option>
            ))}
          </select>
        </label>
      )}
      {error && <div className="notice notice--error">{error}</div>}
    </Modal>
  );
}

export function EmailDialog({ doc, open, onClose }: { doc: DocumentDTO; open: boolean; onClose: () => void }) {
  const { session } = useWorkspace();
  const toast = useToast();
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState(doc.fileName);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setSubject(doc.fileName);
      setError(null);
      setBusy(false);
    }
  }, [open, doc.fileName]);
  const connected = session.gmail.connected;
  return (
    <Modal
      open={open}
      title={`Enviar “${doc.fileName}” por correo`}
      onClose={onClose}
      footer={
        connected ? (
          <>
            <button className="btn" type="button" onClick={onClose}>Cancelar</button>
            <button
              className="btn btn--primary"
              type="button"
              disabled={busy || !to.trim()}
              onClick={async () => {
                setBusy(true);
                setError(null);
                try {
                  const r = await api<{ to: string[] }>(`/api/documents/${doc.id}/email`, { method: "POST", json: { to, subject, message } });
                  toast.info(`Enviado a ${r.to.join(", ")}`);
                  setTo("");
                  setMessage("");
                  onClose();
                } catch (e) {
                  setError(errorMessage(e));
                  setBusy(false);
                }
              }}
            >
              {busy ? "Enviando…" : "Enviar"}
            </button>
          </>
        ) : (
          <button className="btn" type="button" onClick={onClose}>Cerrar</button>
        )
      }
    >
      {!connected ? (
        <p>
          Para enviar documentos, conectá Gmail en <SettingsLink section="conexiones">Ajustes › Conexiones</SettingsLink>. Es una conexión aparte de Google Drive y solo permite enviar
          correos, no leerlos.
          {!session.googleConfigured && " (Antes hay que configurar Google en esta instalación: ver docs/GOOGLE_SETUP.md.)"}
        </p>
      ) : (
        <>
          <p style={{ marginTop: 0, color: "var(--fg-muted)" }}>
            Se envía desde {session.gmail.account} con el archivo adjunto ({formatSize(doc.size)}). No se comparte nada en Google Drive.
          </p>
          <label className="field">
            <span>Para (separá varias direcciones con comas)</span>
            <input type="email" multiple value={to} onChange={(e) => setTo(e.target.value)} autoFocus />
          </label>
          <label className="field">
            <span>Asunto</span>
            <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          </label>
          <label className="field">
            <span>Mensaje</span>
            <textarea rows={4} value={message} onChange={(e) => setMessage(e.target.value)} maxLength={10000} />
          </label>
        </>
      )}
      {error && <div className="notice notice--error">{error}</div>}
    </Modal>
  );
}

export function RevisionsDialog({
  doc,
  open,
  onClose,
  onRestored,
  canRestore,
}: {
  doc: DocumentDTO;
  open: boolean;
  onClose: () => void;
  onRestored: (d: DocumentDTO) => void;
  canRestore: boolean;
}) {
  const { session } = useWorkspace();
  const [revisions, setRevisions] = useState<RevisionDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setRevisions(null);
    setError(null);
    api<{ revisions: RevisionDTO[] }>(`/api/documents/${doc.id}/revisions`)
      .then((r) => setRevisions(r.revisions))
      .catch((e) => setError(errorMessage(e)));
  }, [open, doc.id]);
  return (
    <Modal open={open} title={`Historial de versiones — ${doc.fileName}`} onClose={onClose} footer={<button className="btn" type="button" onClick={onClose}>Cerrar</button>}>
      <p style={{ marginTop: 0, color: "var(--fg-muted)", fontSize: 13 }}>
        {session.storageWhere === "device"
          ? "Las versiones quedan en tu carpeta de Mi espacio, en esta PC (las últimas 30 de cada documento: la de antes de cada sesión de edición y una cada 10 minutos)."
          : session.storageMode === "local"
          ? "Las versiones quedan guardadas en esta PC (las últimas 50 de cada documento). Las marcadas como “conservada” (la de antes de cada sesión de edición, y la anterior a dejar el documento vacío) no se borran."
          : "Las versiones las guarda Google Drive. Drive conserva las intermedias hasta 30 días; las marcadas como “conservada” (la de antes de cada sesión de edición, y la anterior a dejar el documento vacío) no se borran."}
      </p>
      {error && <div className="notice notice--error">{error}</div>}
      {!revisions && !error && <p>Cargando…</p>}
      {revisions && revisions.length === 0 && <p>No hay versiones anteriores.</p>}
      {revisions && revisions.length > 0 && (
        <ul className="list">
          {revisions.map((r, i) => (
            <li key={r.id}>
              <span className="grow">
                {new Date(r.modifiedTime).toLocaleString("es-AR")} · {formatSize(r.size)}
                {i === 0 ? " · actual" : ""}
                {r.keepForever ? " · conservada" : ""}
              </span>
              <a className="btn btn--small" href={`/api/documents/${doc.id}/revisions/${encodeURIComponent(r.id)}`}>Descargar</a>
              {i > 0 && canRestore && (
                <button
                  className="btn btn--small"
                  type="button"
                  disabled={!!busy}
                  onClick={async () => {
                    if (!window.confirm("¿Restaurar esta versión? La versión actual queda en el historial.")) return;
                    setBusy(r.id);
                    try {
                      onRestored(await api<DocumentDTO>(`/api/documents/${doc.id}/revisions/${encodeURIComponent(r.id)}`, { method: "POST" }));
                      onClose();
                    } catch (e) {
                      setError(errorMessage(e));
                    } finally {
                      setBusy(null);
                    }
                  }}
                >
                  {busy === r.id ? "Restaurando…" : "Restaurar"}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

const PLACES: { value: StorageChoice; label: string; hint: string }[] = [
  { value: "local", label: "Esta PC", hint: "Como hasta ahora: el documento queda en tu computadora." },
  { value: "both", label: "PC y Google Drive", hint: "Queda en tu PC y cada vez que se guarda se copia a tu Drive." },
  { value: "drive", label: "Solo Google Drive", hint: "Se guarda en tu Drive y se quita de esta PC." },
];

/** In words: where a document is and how its Drive copy is doing. */
export function storageSummary(doc: DocumentDTO): string | null {
  const s = doc.storage;
  if (!s) return null;
  if (s.effective === "drive") return "en Google Drive";
  if (s.effective === "local") return "en esta PC";
  const d = s.drive.status;
  return d === "synced" ? "en esta PC y en Drive" : d === "pending" ? "en esta PC · copiando a Drive…" : d === "error" || d === "conflict" ? "en esta PC · problema con la copia en Drive" : "en esta PC y en Drive";
}

/**
 * «Dónde se guarda…»: this PC, Google Drive, or both. Drive needs the connection (Conexiones);
 * with «Guardar todos los documentos también en Drive» on, every document is at least in both.
 */
export function StorageDialog({ doc, open, onClose, onChanged }: { doc: DocumentDTO; open: boolean; onClose: () => void; onChanged: (d: DocumentDTO) => void }) {
  const { session } = useWorkspace();
  const toast = useToast();
  const s = doc.storage;
  const [choice, setChoice] = useState<StorageChoice>(s?.choice ?? "local");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setChoice(s?.effective === "both" && s.choice === "local" ? "both" : (s?.choice ?? "local"));
      setError(null);
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, doc.id]);
  if (!s) return null;
  const driveOk = session.drive.connected;
  const saveAll = session.driveSaveAll;
  const current = s.choice === "local" && saveAll ? "both" : s.choice;
  const disabled = (v: StorageChoice) => (v !== "local" && !driveOk) || (v === "local" && saveAll);
  return (
    <Modal
      open={open}
      title={`Dónde se guarda “${doc.fileName}”`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" type="button" onClick={onClose}>Cancelar</button>
          <button
            className="btn btn--primary"
            type="button"
            disabled={busy || choice === current}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const next = await api<DocumentDTO>(`/api/documents/${doc.id}/storage`, { method: "PUT", json: { choice: choice === "both" && saveAll ? "local" : choice } });
                onChanged(next);
                toast.info(choice === "drive" ? "Ahora está solo en Google Drive." : choice === "both" ? "Ahora se guarda en esta PC y en Drive." : "Ahora se guarda solo en esta PC.");
                onClose();
              } catch (e) {
                setError(errorMessage(e));
                setBusy(false);
              }
            }}
          >
            {busy ? (choice === "local" ? "Guardando…" : "Copiando a Drive…") : "Aplicar"}
          </button>
        </>
      }
    >
      <fieldset className="choice-group choice-group--stack">
        <legend className="visually-hidden">Lugar</legend>
        {PLACES.map((p) => (
          <label key={p.value} className="choice" data-selected={choice === p.value} data-disabled={disabled(p.value)}>
            <input type="radio" name="lugar" value={p.value} checked={choice === p.value} disabled={disabled(p.value)} onChange={() => setChoice(p.value)} />
            <span className="choice__text">
              <strong>{p.label}{p.value === current ? " (ahora)" : ""}</strong>
              <small>{p.hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {!driveOk && (
        <p className="settings__note">
          Para guardar en Drive, primero conectá Google Drive en <SettingsLink section="conexiones">Ajustes › Conexiones</SettingsLink>.
          {!session.googleConfigured && " (Antes hay que configurar Google en esta instalación: ver docs/GOOGLE_SETUP.md.)"}
        </p>
      )}
      {saveAll && <p className="settings__note">Está activado «Guardar todos los documentos también en Drive» (en Conexiones): todos quedan al menos en la PC y en Drive.</p>}
      {choice === "drive" && current !== "drive" && <p className="settings__note">Primero se copia a Drive y, cuando la copia está completa, se quita de esta PC.</p>}
      {choice === "local" && current === "both" && <p className="settings__note">La copia que ya está en Drive queda ahí, pero deja de actualizarse.</p>}
      {s.drive.hasCopy && s.effective !== "local" && (
        <p className="settings__note">
          Copia en Drive: {s.drive.status === "synced" ? `al día${s.drive.syncedAt ? ` (${formatDate(s.drive.syncedAt)})` : ""}` : s.drive.status === "pending" ? "copiándose…" : s.drive.error ?? "—"}
        </p>
      )}
      {s.drive.status === "conflict" && (
        <div className="notice notice--warn">
          <span className="grow">{s.drive.error} Podés reemplazarla con la versión de la app, o descargarla antes para no perderla.</span>
          <a className="btn btn--small" href={`/api/documents/${doc.id}/drive-copy`}>Descargar la de Drive</a>
          <button
            className="btn btn--small"
            type="button"
            onClick={async () => {
              try {
                onChanged(await api<DocumentDTO>(`/api/documents/${doc.id}/storage`, { method: "POST", json: { action: "replace" } }));
                toast.info("La copia en Drive quedó igual a la de la app.");
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            Reemplazar en Drive
          </button>
        </div>
      )}
      {s.drive.status === "error" && s.drive.error && <div className="notice notice--error">{s.drive.error}</div>}
      {error && <div className="notice notice--error">{error}</div>}
    </Modal>
  );
}

/**
 * «Nuevo documento»: its name and what it is: a text document (a .docx for WordCraft) or a
 * tierlist (the app's own editor: rows like S/A/B/C/D and pictures to rank).
 */
export function NewDocumentDialog({
  open,
  onClose,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  onCreate: (title: string, kind: "text" | "tierlist" | "pizarra") => Promise<void>;
}) {
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<"text" | "tierlist" | "pizarra">("text");
  // A text document (Word) is what's made by default; the other kinds wait behind «Más formatos».
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setTitle("");
      setKind("text");
      setMore(false);
      setBusy(false);
      setError(null);
    }
  }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError("Escribí un nombre");
    setBusy(true);
    setError(null);
    try {
      await onCreate(title.trim(), kind);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal open={open} title="Nuevo documento" onClose={onClose}>
      <form onSubmit={submit} data-testid="new-document">
        <label className="field">
          <span>Nombre {kind === "tierlist" ? "de la tierlist" : kind === "pizarra" ? "de la pizarra" : "del documento"}</span>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus maxLength={200} placeholder={kind === "tierlist" ? "Ej.: Mejores películas de 2026" : kind === "pizarra" ? "Ej.: Cómo funciona un motor" : undefined} />
        </label>
        <button
          type="button"
          className="new-doc__more"
          aria-expanded={more}
          aria-controls="new-doc-formats"
          onClick={() => {
            // Closing the list goes back to a text document.
            if (more) setKind("text");
            setMore(!more);
          }}
        >
          {more ? "Menos formatos" : "Más formatos"} <span aria-hidden="true">{more ? "▴" : "▾"}</span>
        </button>
        {more && (
          <fieldset className="choice-group choice-group--three" id="new-doc-formats">
            <legend>Formato</legend>
            <label className="choice" data-selected={kind === "text"}>
              <input type="radio" name="tipo-documento" checked={kind === "text"} onChange={() => setKind("text")} />
              <span className="choice__text">
                Documento de texto
                <small>Para escribir, como en Word (.docx).</small>
              </span>
            </label>
            <label className="choice" data-selected={kind === "tierlist"}>
              <input type="radio" name="tipo-documento" checked={kind === "tierlist"} onChange={() => setKind("tierlist")} />
              <span className="choice__text">
                Tierlist
                <small>Filas como S, A, B, C, D para ordenar imágenes o nombres.</small>
              </span>
            </label>
            <label className="choice" data-selected={kind === "pizarra"}>
              <input type="radio" name="tipo-documento" checked={kind === "pizarra"} onChange={() => setKind("pizarra")} />
              <span className="choice__text">
                Pizarra
                <small>Para bocetos, esquemas y explicar ideas, con ecuaciones.</small>
              </span>
            </label>
          </fieldset>
        )}
        {error && <div className="notice notice--error">{error}</div>}
        <div className="modal__foot" style={{ padding: 0, border: 0 }}>
          <button type="button" className="btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="btn btn--primary" disabled={busy}>{busy ? "Creando…" : "Crear y abrir"}</button>
        </div>
      </form>
    </Modal>
  );
}
