"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DocumentDTO, FolderDTO, SortMode } from "@/shared/types";
import { ApiError, api, errorMessage } from "../api";
import { DocCard } from "../components/Cards";
import { useEditor } from "../editor/EditorProvider";
import { Menu } from "../components/Menu";
import { ConfirmModal, PromptModal } from "../components/Modal";
import { useToast } from "../components/Toasts";
import { useCoverPicker } from "../components/useCoverPicker";
import { useSortable } from "../components/useSortable";
import { placeOf, useWorkspace } from "../components/Workspace";

const ACCEPT = ".docx,.docm,.dotx,.dotm,.doc,.dot,.odt,.ott,.fodt,.rtf,.txt,.md,.html,.htm,.tex,.pdf";

/** Inside a folder: its name, a way back to Home, and the grid of documents with their covers. */
export function FolderView({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const { reloadFolders, session } = useWorkspace();
  const { forget } = useEditor();
  const local = session.storageMode === "local";
  const [folder, setFolder] = useState<FolderDTO | null>(null);
  const [docs, setDocs] = useState<DocumentDTO[] | null>(null);
  const [sort, setSort] = useState<SortMode>("manual");
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"new" | "rename" | "delete" | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (nextSort?: SortMode) => {
      try {
        const [f, d] = await Promise.all([
          api<FolderDTO>(`/api/folders/${id}`),
          api<{ sort: SortMode; documents: DocumentDTO[] }>(`/api/folders/${id}/documents${nextSort ? `?sort=${nextSort}` : ""}`),
        ]);
        setFolder(f);
        setDocs(d.documents);
        setSort(d.sort);
        setError(null);
      } catch (e) {
        setError(e instanceof ApiError && e.status === 404 ? "Esta carpeta no existe o fue eliminada." : errorMessage(e));
      }
    },
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  const refresh = useCallback(() => {
    void load();
    void reloadFolders();
  }, [load, reloadFolders]);
  const cover = useCoverPicker(refresh);

  const reorder = useCallback(
    async (next: string[]) => {
      if (!docs) return;
      const byId = new Map(docs.map((d) => [d.id, d]));
      setDocs(next.map((x) => byId.get(x)!).filter(Boolean));
      try {
        await api(`/api/folders/${id}/documents/reorder`, { method: "POST", json: { ids: next } });
      } catch (e) {
        toast.error(`No se pudo guardar el orden: ${errorMessage(e)}`);
        void load();
      }
    },
    [docs, id, load, toast],
  );
  const sortable = useSortable((docs ?? []).map((d) => d.id), sort === "manual", reorder);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const file of Array.from(files)) {
      setUploading(file.name);
      try {
        await api<DocumentDTO>(`/api/folders/${id}/upload`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
          body: file,
        });
        toast.info(`Subido “${file.name}”`);
      } catch (e) {
        toast.error(`No se pudo subir “${file.name}”: ${errorMessage(e)}`);
      }
    }
    setUploading(null);
    refresh();
  };

  if (error) {
    return (
      <div className="page">
        <div className="crumbs"><Link href="/">← Inicio</Link></div>
        <div className="notice notice--error">{error}</div>
      </div>
    );
  }

  return (
    <div className="page page--wide" onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()} onDrop={(e) => {
      if (e.dataTransfer.files.length) {
        e.preventDefault();
        void upload(e.dataTransfer.files);
      }
    }}>
      <div className="crumbs">
        <Link href="/">← Inicio</Link>
        <span aria-hidden="true">/</span>
        <span>{folder?.name ?? "…"}</span>
      </div>
      <section className="section">
        <div className="section__head">
          <h1>{folder?.name ?? "Cargando…"}</h1>
          {folder && (
            <Menu
              label="Acciones de la carpeta"
              items={[
                { label: "Cambiar nombre", onSelect: () => setDialog("rename") },
                { label: "Cambiar portada…", onSelect: () => cover.pick(`/api/folders/${id}/cover`) },
                {
                  label: "Quitar portada",
                  hidden: !folder.hasCover,
                  onSelect: async () => {
                    await api(`/api/folders/${id}/cover`, { method: "DELETE" }).catch((e) => toast.error(errorMessage(e)));
                    refresh();
                  },
                },
                { label: "Eliminar carpeta…", danger: true, separatorBefore: true, onSelect: () => setDialog("delete") },
              ]}
            />
          )}
          <div className="section__tools">
            <select value={sort} onChange={(e) => void load(e.target.value as SortMode)} aria-label="Ordenar documentos">
              <option value="manual">Orden propio (arrastrar)</option>
              <option value="name">Por nombre</option>
              <option value="recent">Modificados recientemente</option>
            </select>
            <button type="button" className="btn" onClick={() => fileInput.current?.click()} disabled={!!uploading}>
              {uploading ? `Subiendo ${uploading}…` : "Subir archivo"}
            </button>
            <button type="button" className="btn btn--primary" onClick={() => setDialog("new")}>
              Nuevo documento
            </button>
          </div>
        </div>
        <input ref={fileInput} type="file" multiple accept={ACCEPT} className="visually-hidden" tabIndex={-1} aria-hidden="true" onChange={(e) => {
          void upload(e.target.files);
          e.target.value = "";
        }} />
        {docs === null && <p>Cargando…</p>}
        {docs?.length === 0 && (
          <div className="empty">
            Esta carpeta está vacía. Creá un documento nuevo, o subí uno (DOCX, ODT, RTF, TXT, Markdown, HTML, PDF…). También podés arrastrar archivos acá.
          </div>
        )}
        {docs && docs.length > 0 && (
          <div className="grid">
            {docs.map((d) => (
              <DocCard
                key={d.id}
                doc={d}
                dragProps={sortable.itemProps(d.id)}
                onChanged={refresh}
                onPickCover={cover.pick}
                onMove={sort === "manual" ? (delta) => sortable.move(d.id, delta) : undefined}
              />
            ))}
          </div>
        )}
      </section>
      {cover.element}
      <PromptModal
        open={dialog === "new"}
        title="Nuevo documento"
        label="Nombre del documento (se crea como .docx)"
        confirmText="Crear y abrir"
        onClose={() => setDialog(null)}
        onConfirm={async (title) => {
          const doc = await api<DocumentDTO>(`/api/folders/${id}/documents`, { method: "POST", json: { title } });
          void reloadFolders();
          router.push(`/documento/${doc.id}`);
        }}
      />
      <PromptModal
        open={dialog === "rename"}
        title="Cambiar nombre de la carpeta"
        label="Nombre"
        initial={folder?.name}
        confirmText="Guardar"
        onClose={() => setDialog(null)}
        onConfirm={async (name) => {
          await api(`/api/folders/${id}`, { method: "PATCH", json: { name } });
          refresh();
        }}
      />
      <ConfirmModal
        open={dialog === "delete"}
        title="Eliminar carpeta"
        confirmText={local ? "Eliminar" : "Mover a la papelera"}
        danger
        onClose={() => setDialog(null)}
        onConfirm={async () => {
          forget({ folderId: id });
          await api(`/api/folders/${id}`, { method: "DELETE" });
          await reloadFolders();
          toast.info(local ? "La carpeta se eliminó" : placeOf(session) === "device" ? "La carpeta se movió a la papelera de tu carpeta" : "La carpeta se movió a la papelera de Google Drive");
          router.push("/");
        }}
      >
        <p>
          {local
            ? `La carpeta “${folder?.name}” y sus documentos se eliminan de la app. En esta PC no hay papelera: no se pueden recuperar desde la app.`
            : placeOf(session) === "device"
              ? `La carpeta “${folder?.name}” y sus documentos van a la papelera de tu carpeta de Mi espacio, en tu PC (.mi-espacio › papelera), de donde los podés recuperar.`
              : `La carpeta “${folder?.name}” y sus documentos van a la papelera de Google Drive (se pueden recuperar durante 30 días).`}
        </p>
      </ConfirmModal>
    </div>
  );
}
