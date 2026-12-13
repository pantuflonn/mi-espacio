"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DocumentDTO } from "@/shared/types";
import { ApiError, api, errorMessage, formatDate } from "../api";
import { EmailDialog, RevisionsDialog, StorageDialog, storageSummary } from "../components/DocDialogs";
import { downloadBytes, useEditor, type ActiveEditor } from "../editor/EditorProvider";
import { getPendingEntry, sync, useSyncStates, type DocSyncState } from "../editor/sync";
import { Menu } from "../components/Menu";
import { useToast } from "../components/Toasts";
import { storageName, useWorkspace } from "../components/Workspace";
import { TierlistEditor } from "../tierlist/TierlistEditor";
import { PizarraEditor } from "../pizarra/PizarraEditor";

/**
 * A document: WordCraft (in the editor slot) for the formats it edits, the app's own editors for
 * .tierlist and .pizarra (Excalidraw), or the browser's own viewer for PDF and images. The bar above shows where the
 * document lives and whether it is in Drive.
 */
export function DocumentView({ id }: { id: string }) {
  const editor = useEditor();
  const router = useRouter();
  const [doc, setDoc] = useState<DocumentDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"email" | "history" | "storage" | null>(null);
  const syncStates = useSyncStates();
  const where = storageName(useWorkspace().session);
  const flushTierlist = useRef<(() => Promise<void>) | null>(null);
  const saveToPc = useSaveToPc(id, !!(editor.active && editor.active.docId === id), flushTierlist);

  useEffect(() => {
    let cancelled = false;
    api<DocumentDTO>(`/api/documents/${id}`)
      .then((d) => {
        if (cancelled) return;
        setDoc(d);
        setError(null);
        if (d.editable) void editor.open(id);
      })
      .catch((e) => !cancelled && setError(e instanceof ApiError && e.status === 404 ? "Este documento no existe o fue eliminado." : errorMessage(e)));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const active = editor.active && editor.active.docId === id ? editor.active : null;
  // The editor's copy of the document is updated on every save; the storage place comes from the latest read.
  const fresher = doc && active && doc.id === active.doc.id && doc.contentVersion >= active.doc.contentVersion;
  const shown = active?.doc.fileName ? { ...active.doc, storage: fresher ? doc.storage : active.doc.storage } : doc;
  const driveStatus = shown?.storage?.drive.status;
  const savedVersion = active?.doc.contentVersion;

  const effective = shown?.storage?.effective;

  // A copy to Drive follows each save: re-read the document while the copy is under way.
  useEffect(() => {
    if (!effective || effective === "local") return;
    let stop = false;
    const reread = async () => {
      try {
        const d = await api<DocumentDTO>(`/api/documents/${id}`);
        if (!stop) setDoc(d);
      } catch {
        /* the next save tries again */
      }
    };
    const t = driveStatus === "pending" ? setInterval(reread, 3000) : setTimeout(reread, 4500);
    return () => {
      stop = true;
      clearInterval(t);
      clearTimeout(t);
    };
  }, [id, driveStatus, savedVersion, effective]);

  if (error) {
    return (
      <div className="page">
        <div className="crumbs"><Link href="/">← Inicio</Link></div>
        <div className="notice notice--error">{error}</div>
      </div>
    );
  }
  if (!shown) return <div className="page">Cargando…</div>;

  const sync$ = syncStates[shown.id];
  const isTierlist = shown.kind === "tierlist";
  const isPizarra = shown.kind === "pizarra";
  const ownEditor = isTierlist || isPizarra;
  return (
    <div className="editor-page">
      <div className="editor-bar">
        <Link href={`/carpeta/${shown.folderId}`} className="btn btn--small" title="Volver a la carpeta (el documento queda abierto)">
          ← {shown.folderName ?? "Carpeta"}
        </Link>
        <span className="editor-bar__title" title={shown.fileName}>{shown.fileName}</span>
        {shown.editable || ownEditor ? (
          <SaveStatus active={active} sync={sync$} doc={shown} onPlace={shown.storage ? () => setDialog("storage") : undefined} />
        ) : (
          <span className="status">Solo lectura en la app (.{shown.ext})</span>
        )}
        <div className="editor-bar__tools">
          {active?.phase === "ready" && (
            <button type="button" className="btn btn--small" onClick={() => void editor.flush()} disabled={!active.editorDirty} title="Guarda ahora sin esperar la pausa">
              Guardar ahora
            </button>
          )}
          <Menu
            label="Más opciones del documento"
            items={[
              { label: "Historial de versiones", onSelect: () => setDialog("history") },
              { label: "Enviar por correo", onSelect: () => setDialog("email") },
              { label: "Guardar en la PC", onSelect: () => void saveToPc() },
            ]}
          />
          <FullscreenButton />
          {active && (
            <button
              type="button"
              className="btn btn--small"
              title="Cerrar el documento y volver a la carpeta"
              onClick={async () => {
                if (await editor.close()) router.push(`/carpeta/${shown.folderId}`);
              }}
            >
              Cerrar
            </button>
          )}
        </div>
      </div>

      <div className="editor-notices">
        {shown.editable && !shown.keepsFormatting && (
          <div className="notice notice--warn">
            <span className="grow">
              .{shown.ext} no guarda formato (negritas, tablas, imágenes). Para conservarlo, usá en el editor Archivo › Guardar como… y elegí .docx: se
              crea un documento nuevo en esta carpeta.
            </span>
          </div>
        )}
        {active?.autosave === false && (
          <div className="notice notice--warn">
            <span className="grow">
              Esta versión de WordCraft no guarda sola. Guardá con <kbd>Ctrl</kbd>+<kbd>S</kbd> (o Archivo › Guardar): cada guardado queda en {where}.
              Para el guardado automático instalá la versión parcheada (ver <code>wordcraft/README.md</code>).
            </span>
          </div>
        )}
        {active?.notice && (
          <div className="notice">
            <span className="grow">{active.notice}</span>
            <button className="btn btn--small" type="button" onClick={editor.dismissNotice}>Entendido</button>
          </div>
        )}
        {active?.takenOver && (
          <div className="notice notice--error">
            <span className="grow">
              Este documento se abrió en {active.takenOver}. Si seguís editando acá, tus cambios se guardarán como una copia aparte para no pisar los de la
              otra sesión.
            </span>
          </div>
        )}
        {active?.newerVersionElsewhere && !active.takenOver && (
          <div className="notice notice--warn">
            <span className="grow">Otra sesión guardó una versión más nueva. Si guardás acá, tus cambios se conservan como una copia aparte.</span>
          </div>
        )}
        {sync$?.status === "error" && (
          <div className="notice notice--error">
            <span className="grow">{sync$.message}</span>
            <button className="btn btn--small" type="button" onClick={() => sync.kick(shown.id)}>Reintentar</button>
          </div>
        )}
      </div>

      {shown.editable ? (
        <EditorSlot active={active} doc={shown} />
      ) : isTierlist ? (
        <TierlistEditor key={shown.id} doc={shown} flushRef={flushTierlist} />
      ) : isPizarra ? (
        <PizarraEditor key={shown.id} doc={shown} flushRef={flushTierlist} />
      ) : (
        <iframe className="viewer-frame" src={`/api/documents/${shown.id}/content`} title={shown.fileName} />
      )}

      <EmailDialog doc={shown} open={dialog === "email"} onClose={() => setDialog(null)} />
      <StorageDialog doc={shown} open={dialog === "storage"} onClose={() => setDialog(null)} onChanged={(d) => setDoc(d)} />
      <RevisionsDialog
        doc={shown}
        open={dialog === "history"}
        onClose={() => setDialog(null)}
        canRestore={(shown.editable || ownEditor) && !active?.editorDirty && !sync.hasPending(shown.id)}
        onRestored={async () => {
          // Reopen so the editor shows the restored content.
          if (active) await editor.close({ force: true });
          window.location.reload();
        }}
      />
    </div>
  );
}

function SaveStatus({ active, sync: s, doc, onPlace }: { active: ActiveEditor | null; sync: DocSyncState | undefined; doc: DocumentDTO; onPlace?: () => void }) {
  const { session } = useWorkspace();
  const place = storageSummary(doc);
  const where = doc.storage?.effective === "drive" ? "Google Drive" : storageName(session);
  let state = "saved";
  let text = `Guardado en ${where}`;
  if (s && s.status !== "saved") {
    state = s.status;
    text =
      s.status === "saving"
        ? `Guardando en ${where}…`
        : s.status === "pending"
          ? "Pendiente de subir…"
          : s.status === "offline"
            ? "Sin conexión: guardado en este navegador"
            : s.status === "retrying"
              ? "Error al subir, reintentando"
              : s.status === "auth"
                ? "Sesión vencida: cambios pendientes"
                : s.status === "conflict"
                  ? "Guardado como copia (conflicto)"
                  : "Error al guardar";
  } else if (active?.editorDirty) {
    state = "dirty";
    text = active.autosave ? "Cambios sin guardar…" : "Cambios sin guardar (Ctrl+S)";
  } else if (active?.phase === "loading" || active?.phase === "checking") {
    state = "pending";
    text = "Abriendo…";
  } else if (s?.lastSavedAt) {
    text = `Guardado en ${where} · ${formatDate(s.lastSavedAt)}`;
  }
  const status = (
    <span className="status" data-state={state} title={s?.message} aria-live="polite" data-testid="save-status">
      <span className="status__dot" />
      {text}
    </span>
  );
  if (!onPlace || !place) return status;
  // Local mode: where the document is kept, and a way to change it.
  return (
    <span className="status-group">
      {status}
      <button type="button" className="status__place" onClick={onPlace} title="Elegir si se guarda en esta PC, en Google Drive o en ambos" data-testid="storage-place">
        {place}
      </button>
    </span>
  );
}

function EditorSlot({ active, doc }: { active: ActiveEditor | null; doc: DocumentDTO }) {
  const editor = useEditor();
  const router = useRouter();
  const phase = active?.phase ?? "checking";
  const showsFrame = phase === "loading" || phase === "ready";
  return (
    <div className="editor-slot" ref={showsFrame ? editor.setSlot : undefined}>
      {phase === "checking" && <div className="editor-slot__msg">Preparando el documento…</div>}
      {phase === "loading" && <div className="editor-slot__msg">Cargando WordCraft… (la primera vez puede tardar: el editor pesa unos 22 MB; después queda guardado en el navegador)</div>}
      {phase === "busy-elsewhere" && (
        <div className="editor-slot__msg">
          <p>
            “{doc.fileName}” está abierto en <strong>{active?.otherEditor?.label}</strong> (actividad {formatDate(active?.otherEditor?.since)}).
            <br />
            Editarlo en dos lugares a la vez puede generar conflictos; si pasa, nada se pierde: la segunda versión se guarda como copia.
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" type="button" onClick={() => router.push(`/carpeta/${doc.folderId}`)}>Volver</button>
            <button className="btn btn--primary" type="button" onClick={() => void editor.openAnyway()}>Abrir igualmente</button>
          </div>
        </div>
      )}
      {phase === "failed" && (
        <div className="editor-slot__msg">
          <div className="notice notice--error">{active?.error ?? "No se pudo abrir el editor"}</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn" type="button" onClick={() => void editor.retry()}>
              {editor.embed === "page" ? "Recargar la página" : "Reintentar"}
            </button>
            <a className="btn" href={`/api/documents/${doc.id}/content?download=1`}>Descargar el archivo</a>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * "Guardar en la PC": asks the editor for its latest changes, waits until they are stored, and
 * downloads the up-to-date file. Without a connection it downloads the copy kept in this browser.
 */
function useSaveToPc(docId: string, hasEditor: boolean, flushTierlist: { current: (() => Promise<void>) | null }): () => Promise<void> {
  const editor = useEditor();
  const toast = useToast();
  const busy = useRef(false);
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return async () => {
    if (busy.current) return;
    busy.current = true;
    toast.info("Preparando el archivo con los últimos cambios…");
    try {
      if (hasEditor) {
        await editor.flush();
        await sleep(600);
      }
      if (flushTierlist.current) await flushTierlist.current();
      const deadline = Date.now() + 20_000;
      while ((sync.hasPending(docId) || (await getPendingEntry(docId).catch(() => undefined))) && Date.now() < deadline) {
        const s = sync.state(docId)?.status;
        if (s === "offline" || s === "error" || s === "auth") break;
        await sleep(400);
      }
      const pending = await getPendingEntry(docId).catch(() => undefined);
      if (pending) {
        downloadBytes(pending.bytes, pending.fileName);
      } else {
        const a = document.createElement("a");
        a.href = `/api/documents/${docId}/content?download=1`;
        a.click();
      }
    } finally {
      busy.current = false;
    }
  };
}

/**
 * Full screen: the page fills the whole monitor, without the browser's tabs and address bar (Esc or
 * F11 leaves it). The editor follows the new size by itself.
 */
function FullscreenButton() {
  const toast = useToast();
  const [on, setOn] = useState(false);
  const [supported, setSupported] = useState(true);
  useEffect(() => {
    setSupported(document.fullscreenEnabled);
    const update = () => setOn(!!document.fullscreenElement);
    update();
    document.addEventListener("fullscreenchange", update);
    return () => document.removeEventListener("fullscreenchange", update);
  }, []);
  if (!supported) return null;
  const label = on ? "Salir de pantalla completa" : "Pantalla completa (sin las barras del navegador)";
  return (
    <button
      type="button"
      className="btn btn--small btn--icon"
      aria-label={label}
      title={label}
      aria-pressed={on}
      onClick={() => {
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
        else
          void document.documentElement
            .requestFullscreen({ navigationUI: "hide" })
            .catch(() => toast.error("El navegador no permitió la pantalla completa. Probá con la tecla F11."));
      }}
    >
      {on ? "⤡" : "⛶"}
    </button>
  );
}
