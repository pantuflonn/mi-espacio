"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { CommentAnchor, FavoriteCommentDTO } from "@/shared/types";
import { ApiError, api, errorMessage } from "../api";
import { useWorkspace } from "../components/Workspace";
import { CommentsPanel } from "./CommentsPanel";
import { WordCraftReader, keepEditorPreferences } from "./wordcraftReader";

interface Meta {
  id: string;
  title: string;
  ext: string;
  ownerName: string;
  updatedAt: number;
}

type Phase = "loading" | "ready" | "failed";

/**
 * The reading view of a document in someone's Favoritos: the document alone (WordCraft in Focus,
 * protected, see wordcraftReader.ts) and the comments beside it. Nothing here can change or save
 * the document; going back leaves it exactly as it was. Its owner edits it from the library.
 */
export function ReaderView({ ownerId, docId }: { ownerId: string; docId: string }) {
  const { session } = useWorkspace();
  const frame = useRef<HTMLIFrameElement>(null);
  const [reader, setReader] = useState<WordCraftReader | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [comments, setComments] = useState<FavoriteCommentDTO[]>([]);
  const [unplaced, setUnplaced] = useState<Set<string>>(new Set());
  const [panel, setPanel] = useState(true);
  const [pending, setPending] = useState<{ anchor: CommentAnchor | null; at: number } | null>(null);
  const mine = ownerId === session.user.id;
  const back = mine ? "/perfil" : `/perfil/${ownerId}`;
  const src = `/wordcraft-lector/index.html?host=parent&author=${encodeURIComponent(session.profile.displayName)}`;

  useEffect(() => {
    const iframe = frame.current;
    if (!iframe) return;
    let cancelled = false;
    const restorePrefs = keepEditorPreferences();
    const r = new WordCraftReader(iframe);
    r.onNativeComment = (anchor) => {
      setPanel(true);
      setPending({ anchor, at: Date.now() });
    };
    (async () => {
      try {
        const [m, list, res] = await Promise.all([
          api<Meta>(`/api/people/${ownerId}/showcase/${docId}`),
          api<{ comments: FavoriteCommentDTO[] }>(`/api/favorites/${ownerId}/${docId}/comments`),
          fetch(`/api/people/${ownerId}/showcase/${docId}/content`, { credentials: "same-origin" }),
        ]);
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string };
          throw new ApiError(res.status, "content", body.message ?? `No se pudo abrir el documento (${res.status})`);
        }
        const bytes = await res.arrayBuffer();
        if (cancelled) return;
        setMeta(m);
        setComments(list.comments);
        const theme = document.documentElement.dataset.themePref === "dark" ? "dark" : document.documentElement.dataset.themePref === "light" ? "light" : "system";
        const { unplaced: gone } = await r.open({
          name: `${m.title}.${m.ext}`,
          bytes,
          readerName: session.profile.displayName,
          theme,
          comments: list.comments.filter((c) => !c.parentId).map((c) => ({ id: c.id, anchor: c.anchor, body: c.body, authorName: c.author.name })),
        });
        if (cancelled) return;
        setUnplaced(gone);
        setReader(r);
        setPhase("ready");
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof ApiError && e.status === 404 ? "Este documento ya no está disponible." : errorMessage(e));
        setPhase("failed");
      }
    })();
    const onPageHide = () => restorePrefs();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      r.dispose();
      window.removeEventListener("pagehide", onPageHide);
      restorePrefs();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, docId]);

  const count = comments.length;
  return (
    <div className="editor-page reader-page">
      <div className="editor-bar">
        <Link href={back} className="btn btn--small">← {mine ? "Mi perfil" : `Perfil de ${meta?.ownerName ?? "…"}`}</Link>
        <span className="editor-bar__title" title={meta?.title}>{meta?.title ?? "Cargando…"}</span>
        <span className="status" data-state="readonly" data-testid="readonly-status">
          <span className="status__dot" />
          Modo lectura{mine ? " · así lo ven los demás" : ""}
        </span>
        <div className="editor-bar__tools">
          {mine && <Link className="btn btn--small" href={`/documento/${docId}`}>Editar mi documento</Link>}
          <button type="button" className="btn btn--small" aria-pressed={panel} onClick={() => setPanel((p) => !p)}>
            Comentarios{count ? ` (${count})` : ""}
          </button>
        </div>
      </div>
      <div className="reader-body">
        <div className="reader-doc">
          <iframe ref={frame} src={src} title={meta ? `Lectura: ${meta.title}` : "Lectura"} className="reader-frame" style={{ visibility: phase === "ready" ? "visible" : "hidden" }} />
          {/* Focus mode leaves a small «⋯» at the top that drops the (locked) ribbon down: covered. */}
          {phase === "ready" && <div className="reader-doc__guard" aria-hidden="true" />}
          {phase === "loading" && <div className="editor-slot__msg">Preparando la lectura…</div>}
          {phase === "failed" && (
            <div className="editor-slot__msg">
              <div className="notice notice--error">{error ?? "No se pudo abrir el documento"}</div>
              <Link className="btn" href={back}>Volver al perfil</Link>
            </div>
          )}
        </div>
        {panel && phase !== "failed" && (
          <CommentsPanel
            ownerId={ownerId}
            docId={docId}
            comments={comments}
            setComments={setComments}
            reader={reader}
            unplaced={unplaced}
            pendingAnchor={pending}
            onClose={() => setPanel(false)}
          />
        )}
      </div>
    </div>
  );
}
