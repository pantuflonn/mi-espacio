"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { DocumentDTO, FolderDTO, SortMode } from "@/shared/types";
import { ApiError, api, errorMessage } from "../api";
import { DocCard, FolderCard, folderContents } from "../components/Cards";
import { NewDocumentDialog } from "../components/DocDialogs";
import { useEditor } from "../editor/EditorProvider";
import { Menu } from "../components/Menu";
import { ConfirmModal, PromptModal } from "../components/Modal";
import { useToast } from "../components/Toasts";
import { useCoverPicker } from "../components/useCoverPicker";
import { useDropIntoFolder } from "../components/useDropIntoFolder";
import { useSortable } from "../components/useSortable";
import { placeOf, useWorkspace } from "../components/Workspace";
import { trashWords, undoAction } from "../papelera";
import { COVER_EVENT } from "../pizarra/events";

const ACCEPT = ".docx,.docm,.dotx,.dotm,.doc,.dot,.odt,.ott,.fodt,.rtf,.txt,.md,.html,.htm,.tex,.pdf,.tierlist,.pizarra";

/**
 * Inside a folder: where it is (Inicio › Facultad › Cálculos), the folders inside it (they show only
 * here, never on Inicio) and its documents, with their covers.
 */
export function FolderView({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const { reloadFolders, session } = useWorkspace();
  const { forget } = useEditor();
  const [folder, setFolder] = useState<FolderDTO | null>(null);
  const [subfolders, setSubfolders] = useState<FolderDTO[] | null>(null);
  const [docs, setDocs] = useState<DocumentDTO[] | null>(null);
  const [sort, setSort] = useState<SortMode>("manual");
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"new" | "newFolder" | "rename" | "delete" | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(
    async (nextSort?: SortMode) => {
      try {
        const q = nextSort ? `?sort=${nextSort}` : "";
        const [f, d, sub] = await Promise.all([
          api<FolderDTO>(`/api/folders/${id}`),
          api<{ sort: SortMode; documents: DocumentDTO[] }>(`/api/folders/${id}/documents${q}`),
          api<{ folders: FolderDTO[] }>(`/api/folders/${id}/folders${q}`).catch(() => ({ folders: [] as FolderDTO[] })),
        ]);
        setFolder(f);
        setSubfolders(sub.folders);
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
  // A pizarra just left puts its cover a moment later (PizarraEditor): shown when it arrives.
  useEffect(() => {
    const onCover = () => void load();
    window.addEventListener(COVER_EVENT, onCover);
    return () => window.removeEventListener(COVER_EVENT, onCover);
  }, [load]);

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

  const reorderFolders = useCallback(
    async (next: string[]) => {
      if (!subfolders) return;
      const byId = new Map(subfolders.map((f) => [f.id, f]));
      setSubfolders(next.map((x) => byId.get(x)!).filter(Boolean));
      try {
        await api("/api/folders/reorder", { method: "POST", json: { ids: next, parentId: id } });
      } catch (e) {
        toast.error(`No se pudo guardar el orden: ${errorMessage(e)}`);
        void load();
      }
    },
    [subfolders, id, load, toast],
  );
  const folderSortable = useSortable((subfolders ?? []).map((f) => f.id), sort === "manual", reorderFolders);

  // What «Deshacer» refreshes: the folder on screen then, if the person went on to another one.
  const latest = useRef({ refresh });
  useEffect(() => {
    latest.current = { refresh };
  }, [refresh]);
  const moveInto = useCallback(
    async (docId: string, folderId: string) => {
      const doc = docs?.find((d) => d.id === docId);
      if (!docs || !doc) return;
      const order = docs.map((d) => d.id);
      setDocs(docs.filter((d) => d.id !== docId));
      try {
        const moved = await api<DocumentDTO>(`/api/documents/${docId}`, { method: "PATCH", json: { folderId } });
        toast.info(`“${doc.title}” se movió a “${moved.folderName}”`, {
          label: "Deshacer",
          run: async () => {
            try {
              await api(`/api/documents/${docId}`, { method: "PATCH", json: { folderId: id } });
              // Back in its place, not at the end.
              if (sort === "manual") await api(`/api/folders/${id}/documents/reorder`, { method: "POST", json: { ids: order } });
            } catch (e) {
              toast.error(`No se pudo deshacer: ${errorMessage(e)}`);
            }
            latest.current.refresh();
          },
        });
      } catch (e) {
        toast.error(`No se pudo mover “${doc.title}”: ${errorMessage(e)}`);
      }
      latest.current.refresh();
    },
    [docs, id, sort, toast],
  );
  const into = useDropIntoFolder(moveInto, sortable.reset);
  const parentHref = folder?.parentId ? `/carpeta/${folder.parentId}` : "/";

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
      <nav className="crumbs" aria-label="Dónde estás">
        <Link href="/">← Inicio</Link>
        {(folder?.path ?? [{ id, name: folder?.name ?? "…" }]).map((p, i, all) => (
          <span key={p.id} className="crumbs__step">
            <span aria-hidden="true">/</span>
            {i < all.length - 1 ? <Link href={`/carpeta/${p.id}`} {...into.target(p.id)}>{p.name}</Link> : <span aria-current="page">{p.name}</span>}
          </span>
        ))}
      </nav>
      <section className="section">
        <div className="section__head">
          <h1>{folder?.name ?? "Cargando…"}</h1>
          {folder && (
            <Menu
              label="Acciones de la carpeta"
              items={[
                { label: "Nueva carpeta adentro…", onSelect: () => setDialog("newFolder") },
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
            <select value={sort} onChange={(e) => void load(e.target.value as SortMode)} aria-label="Ordenar carpetas y documentos">
              <option value="manual">Orden propio (arrastrar)</option>
              <option value="name">Por nombre</option>
              <option value="recent">Modificados recientemente</option>
            </select>
            <button type="button" className="btn" onClick={() => setDialog("newFolder")}>
              Nueva carpeta
            </button>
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
        {docs?.length === 0 && subfolders?.length === 0 && (
          <div className="empty">
            Esta carpeta está vacía. Creá un documento nuevo o una carpeta adentro, o subí un archivo (DOCX, ODT, RTF, TXT, Markdown, HTML, PDF…). También podés arrastrar
            archivos acá.
          </div>
        )}
        {subfolders && subfolders.length > 0 && (
          <>
            <h2 className="section__sub">Carpetas</h2>
            <div className="grid" data-testid="subfolders">
              {subfolders.map((f) => (
                <FolderCard
                  key={f.id}
                  folder={f}
                  dragProps={into.target(f.id, folderSortable.itemProps(f.id))}
                  onChanged={refresh}
                  onPickCover={cover.pick}
                  onMove={sort === "manual" ? (delta) => folderSortable.move(f.id, delta) : undefined}
                />
              ))}
            </div>
            {docs && docs.length > 0 && <h2 className="section__sub">Documentos</h2>}
          </>
        )}
        {docs && docs.length > 0 && (
          <div className="grid">
            {docs.map((d) => (
              <DocCard
                key={d.id}
                doc={d}
                dragProps={into.source(d.id, sortable.itemProps(d.id))}
                onChanged={refresh}
                onPickCover={cover.pick}
                onMove={sort === "manual" ? (delta) => sortable.move(d.id, delta) : undefined}
              />
            ))}
          </div>
        )}
      </section>
      {cover.element}
      <NewDocumentDialog
        open={dialog === "new"}
        onClose={() => setDialog(null)}
        onCreate={async (title, kind) => {
          const doc = await api<DocumentDTO>(`/api/folders/${id}/documents`, { method: "POST", json: { title, kind } });
          void reloadFolders();
          router.push(`/documento/${doc.id}`);
        }}
      />
      <PromptModal
        open={dialog === "newFolder"}
        title={`Nueva carpeta en “${folder?.name ?? ""}”`}
        label="Nombre de la carpeta (aparece solo adentro de esta, no en el Inicio)"
        confirmText="Crear"
        onClose={() => setDialog(null)}
        onConfirm={async (name) => {
          await api(`/api/folders`, { method: "POST", json: { name, parentId: id } });
          void load();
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
        confirmText={trashWords(session, "").button}
        danger
        onClose={() => setDialog(null)}
        onConfirm={async () => {
          const r = await api<{ folderIds?: string[] }>(`/api/folders/${id}`, { method: "DELETE" });
          for (const f of r.folderIds ?? [id]) forget({ folderId: f });
          await reloadFolders();
          const name = folder?.name ?? "La carpeta";
          const undo =
            placeOf(session) === "device"
              ? undefined
              : undoAction("folder", id, () => {
                  void reloadFolders();
                  router.push(`/carpeta/${id}`);
                }, toast.error);
          toast.info(`“${name}” ${trashWords(session, "").done}`, undo);
          router.push(parentHref);
        }}
      >
        <p>{trashWords(session, `La carpeta “${folder?.name}”, con todo lo que tiene adentro${folder ? ` (${folderContents(folder)})` : ""},`).confirm}</p>
      </ConfirmModal>
    </div>
  );
}
