"use client";

import { useState, type HTMLAttributes } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DocumentDTO, FolderDTO } from "@/shared/types";
import { api, errorMessage, formatDate, formatSize } from "../api";
import { useEditor } from "../editor/EditorProvider";
import { useSyncStates } from "../editor/sync";
import { Cover } from "./Cover";
import { EmailDialog, MoveDialog, RevisionsDialog, StorageDialog } from "./DocDialogs";
import { Menu, type MenuItem } from "./Menu";
import { ConfirmModal, PromptModal } from "./Modal";
import { useToast } from "./Toasts";
import { placeOf, useWorkspace } from "./Workspace";
import { trashWords, undoAction } from "../papelera";

/** «2 carpetas · 3 documentos» (what is right inside a folder). */
export function folderContents(f: Pick<FolderDTO, "documentCount" | "folderCount">): string {
  const docs = f.documentCount === 1 ? "1 documento" : `${f.documentCount} documentos`;
  if (!f.folderCount) return docs;
  return `${f.folderCount === 1 ? "1 carpeta" : `${f.folderCount} carpetas`} · ${docs}`;
}

type DragProps = Partial<HTMLAttributes<HTMLDivElement>> & Record<string, unknown>;

export function FolderCard({
  folder,
  dragProps,
  onChanged,
  onPickCover,
  onMove,
  showPath,
}: {
  folder: FolderDTO;
  dragProps?: DragProps;
  onChanged: () => void;
  onPickCover: (endpoint: string) => void;
  onMove?: (delta: -1 | 1) => void;
  /** Says which folder it is in (search results). */
  showPath?: boolean;
}) {
  const toast = useToast();
  const { session, reloadFolders } = useWorkspace();
  const above = showPath && folder.parentId && folder.pathName ? folder.pathName.split(" › ").slice(0, -1).join(" › ") : "";
  const { forget } = useEditor();
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const items: MenuItem[] = [
    { label: "Abrir", href: `/carpeta/${folder.id}` },
    { label: "Cambiar nombre", onSelect: () => setDialog("rename") },
    { label: "Cambiar portada…", onSelect: () => onPickCover(`/api/folders/${folder.id}/cover`) },
    {
      label: "Quitar portada",
      hidden: !folder.hasCover,
      onSelect: async () => {
        try {
          await api(`/api/folders/${folder.id}/cover`, { method: "DELETE" });
          onChanged();
        } catch (e) {
          toast.error(errorMessage(e));
        }
      },
    },
    { label: "Mover a la izquierda", hidden: !onMove, separatorBefore: true, onSelect: () => onMove?.(-1) },
    { label: "Mover a la derecha", hidden: !onMove, onSelect: () => onMove?.(1) },
    { label: "Eliminar carpeta…", danger: true, separatorBefore: true, onSelect: () => setDialog("delete") },
  ];
  return (
    <div className="card" {...dragProps} data-testid="folder-card">
      <Link className="card__open" href={`/carpeta/${folder.id}`} draggable={false}>
        <Cover src={folder.hasCover ? `/api/folders/${folder.id}/cover` : null} version={folder.coverVersion} placeholder={folder.name.slice(0, 1)} />
        <div className="card__body">
          <span className="card__title" title={folder.name}>{folder.name}</span>
          <span className="card__meta">{folderContents(folder)}</span>
          {above && <span className="card__meta">en {above}</span>}
        </div>
      </Link>
      <div className="card__menu">
        <Menu label={`Acciones de la carpeta ${folder.name}`} items={items} />
      </div>
      <PromptModal
        open={dialog === "rename"}
        title="Cambiar nombre de la carpeta"
        label="Nombre"
        initial={folder.name}
        confirmText="Guardar"
        onClose={() => setDialog(null)}
        onConfirm={async (name) => {
          await api(`/api/folders/${folder.id}`, { method: "PATCH", json: { name } });
          onChanged();
        }}
      />
      <ConfirmModal
        open={dialog === "delete"}
        title="Eliminar carpeta"
        confirmText={trashWords(session, "").button}
        danger
        onClose={() => setDialog(null)}
        onConfirm={async () => {
          const r = await api<{ folderIds?: string[] }>(`/api/folders/${folder.id}`, { method: "DELETE" });
          for (const f of r.folderIds ?? [folder.id]) forget({ folderId: f });
          const undo =
            placeOf(session) === "device"
              ? undefined
              : undoAction("folder", folder.id, () => {
                  onChanged();
                  void reloadFolders();
                }, toast.error);
          toast.info(`“${folder.name}” ${trashWords(session, "").done}`, undo);
          onChanged();
        }}
      >
        <p>{trashWords(session, `La carpeta “${folder.name}”, con todo lo que tiene adentro (${folderContents(folder)}),`).confirm}</p>
      </ConfirmModal>
    </div>
  );
}

export function DocCard({
  doc,
  dragProps,
  onChanged,
  onPickCover,
  onMove,
  showFolder,
}: {
  doc: DocumentDTO;
  dragProps?: DragProps;
  onChanged: () => void;
  onPickCover: (endpoint: string) => void;
  onMove?: (delta: -1 | 1) => void;
  showFolder?: boolean;
}) {
  const toast = useToast();
  const router = useRouter();
  const { reloadFolders, session } = useWorkspace();
  const { forget } = useEditor();
  const sync = useSyncStates()[doc.id];
  const [dialog, setDialog] = useState<"rename" | "delete" | "move" | "email" | "history" | "storage" | null>(null);
  const href = `/documento/${doc.id}`;
  const items: MenuItem[] = [
    { label: doc.editable || doc.kind === "tierlist" || doc.kind === "pizarra" ? "Abrir en el editor" : "Ver", onSelect: () => router.push(href) },
    { label: "Cambiar nombre", onSelect: () => setDialog("rename") },
    { label: "Cambiar portada…", onSelect: () => onPickCover(`/api/documents/${doc.id}/cover`) },
    {
      label: "Quitar portada",
      hidden: !doc.hasCover,
      onSelect: async () => {
        try {
          await api(`/api/documents/${doc.id}/cover`, { method: "DELETE" });
          onChanged();
        } catch (e) {
          toast.error(errorMessage(e));
        }
      },
    },
    { label: "Mover a otra carpeta…", onSelect: () => setDialog("move") },
    { label: "Dónde se guarda…", hidden: !doc.storage, onSelect: () => setDialog("storage") },
    { label: "Mover a la izquierda", hidden: !onMove, onSelect: () => onMove?.(-1) },
    { label: "Mover a la derecha", hidden: !onMove, onSelect: () => onMove?.(1) },
    { label: "Guardar en la PC (descargar)", separatorBefore: true, href: `/api/documents/${doc.id}/content?download=1` },
    { label: "Enviar por correo…", onSelect: () => setDialog("email") },
    { label: "Historial de versiones…", onSelect: () => setDialog("history") },
    { label: "Eliminar…", danger: true, separatorBefore: true, onSelect: () => setDialog("delete") },
  ];
  const pending = sync && sync.status !== "saved";
  return (
    <div className="card" {...dragProps} data-testid="doc-card">
      <Link className="card__open" href={href} draggable={false}>
        <Cover src={doc.hasCover ? `/api/documents/${doc.id}/cover` : null} version={doc.coverVersion} placeholder={doc.ext} />
        <div className="card__body">
          <span className="card__title" title={doc.fileName}>{doc.title}</span>
          <span className="card__meta">
            .{doc.ext} · {formatSize(doc.size)}
            {doc.storage && doc.storage.effective !== "local" && (
              <span className="card__place" data-place={doc.storage.effective} title={doc.storage.drive.error ?? undefined}>
                {" · "}
                {doc.storage.effective === "drive" ? "en Drive" : "PC y Drive"}
                {doc.storage.drive.status === "error" || doc.storage.drive.status === "conflict" ? " (!)" : ""}
              </span>
            )}
          </span>
          <span className="card__meta">{formatDate(doc.contentUpdatedAt)}</span>
          {showFolder && doc.folderName && <span className="card__meta">en {doc.folderName}</span>}
        </div>
      </Link>
      {pending && <span className="card__badge" title={sync.message}>sin sincronizar</span>}
      <div className="card__menu">
        <Menu label={`Acciones del documento ${doc.title}`} items={items} />
      </div>
      <PromptModal
        open={dialog === "rename"}
        title="Cambiar nombre del documento"
        label={`Nombre (la extensión .${doc.ext} se mantiene)`}
        initial={doc.title}
        confirmText="Guardar"
        onClose={() => setDialog(null)}
        onConfirm={async (title) => {
          await api(`/api/documents/${doc.id}`, { method: "PATCH", json: { title } });
          onChanged();
        }}
      />
      <ConfirmModal
        open={dialog === "delete"}
        title="Eliminar documento"
        confirmText={trashWords(session, "").button}
        danger
        onClose={() => setDialog(null)}
        onConfirm={async () => {
          forget({ docId: doc.id });
          await api(`/api/documents/${doc.id}`, { method: "DELETE" });
          await reloadFolders();
          const undo = placeOf(session) === "device" ? undefined : undoAction("document", doc.id, onChanged, toast.error);
          toast.info(`“${doc.fileName}” ${trashWords(session, "").done}`, undo);
          onChanged();
        }}
      >
        <p>{trashWords(session, `“${doc.fileName}”`).confirm}</p>
      </ConfirmModal>
      <MoveDialog
        doc={doc}
        open={dialog === "move"}
        onClose={() => setDialog(null)}
        onMoved={(d) => {
          toast.info(`Movido a ${d.folderName}`);
          onChanged();
        }}
      />
      <EmailDialog doc={doc} open={dialog === "email"} onClose={() => setDialog(null)} />
      <StorageDialog doc={doc} open={dialog === "storage"} onClose={() => setDialog(null)} onChanged={() => onChanged()} />
      <RevisionsDialog doc={doc} open={dialog === "history"} onClose={() => setDialog(null)} canRestore={doc.editable || doc.kind === "tierlist" || doc.kind === "pizarra"} onRestored={() => onChanged()} />
    </div>
  );
}
