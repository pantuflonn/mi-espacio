"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useEditor } from "../editor/EditorProvider";
import { useWorkspace } from "../components/Workspace";

/**
 * A document from someone's showcase, open in the editor for reading only: nothing can be changed
 * or saved. (Its own look for reading will come later; for now it is the editor, protected.)
 */
export function ShowcaseReadView({ ownerId, docId }: { ownerId: string; docId: string }) {
  const editor = useEditor();
  const { session } = useWorkspace();
  useEffect(() => {
    void editor.openReadOnly(ownerId, docId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, docId]);
  const key = `view:${ownerId}:${docId}`;
  const active = editor.active?.docId === key ? editor.active : null;
  const phase = active?.phase ?? "checking";
  const showsFrame = phase === "loading" || phase === "ready";
  const mine = ownerId === session.user.id;
  const back = mine ? "/perfil" : `/perfil/${ownerId}`;
  return (
    <div className="editor-page">
      <div className="editor-bar">
        <Link href={back} className="btn btn--small">← {mine ? "Mi perfil" : `Perfil de ${active?.readOnly?.ownerName ?? "…"}`}</Link>
        <span className="editor-bar__title" title={active?.doc.fileName}>{active?.doc.title ?? "Cargando…"}</span>
        <span className="status" data-state="readonly" data-testid="readonly-status">
          <span className="status__dot" />
          Solo lectura{mine ? " · así lo ven los demás" : ""}
        </span>
        {mine && (
          <div className="editor-bar__tools">
            <Link className="btn btn--small" href={`/documento/${docId}`}>Editar mi documento</Link>
          </div>
        )}
      </div>
      {active?.notice && (
        <div className="editor-notices">
          <div className="notice">
            <span className="grow">{active.notice}</span>
            <button className="btn btn--small" type="button" onClick={editor.dismissNotice}>Entendido</button>
          </div>
        </div>
      )}
      <div className="editor-slot" ref={showsFrame ? editor.setSlot : undefined}>
        {phase === "checking" && <div className="editor-slot__msg">Preparando el documento…</div>}
        {phase === "loading" && <div className="editor-slot__msg">Cargando WordCraft…</div>}
        {phase === "failed" && (
          <div className="editor-slot__msg">
            <div className="notice notice--error">{active?.error ?? "No se pudo abrir el documento"}</div>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="btn" type="button" onClick={() => void editor.retry()}>{editor.embed === "page" ? "Recargar la página" : "Reintentar"}</button>
              <Link className="btn" href={back}>Volver al perfil</Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
