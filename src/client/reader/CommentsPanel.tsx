"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { CommentAnchor, FavoriteCommentDTO } from "@/shared/types";
import { api, errorMessage } from "../api";
import { ReportDialog } from "../components/People";
import { Avatar } from "../components/Profile";
import { useToast } from "../components/Toasts";
import type { WordCraftReader } from "./wordcraftReader";

function when(ms: number): string {
  return new Date(ms).toLocaleString("es-AR", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Quote({ anchor, unplaced, onReveal }: { anchor: CommentAnchor; unplaced: boolean; onReveal: () => void }) {
  return unplaced ? (
    <span className="cmt-quote cmt-quote--gone" title="Ese fragmento cambió o ya no está en el documento">«{anchor.quote}» · el fragmento cambió</span>
  ) : (
    <button type="button" className="cmt-quote" onClick={onReveal} title="Ir a este fragmento del documento">
      «{anchor.quote}»
    </button>
  );
}

/**
 * The comments of a document read from Favoritos: who wrote each one and when, replies, and the
 * fragment it is about (a click shows it in the page). New comments are about the text selected in
 * the page, or about the whole document. They are kept by the app, never in the document.
 */
export function CommentsPanel({
  ownerId,
  docId,
  comments,
  setComments,
  reader,
  unplaced,
  pendingAnchor,
  onClose,
}: {
  ownerId: string;
  docId: string;
  comments: FavoriteCommentDTO[];
  setComments: (f: (c: FavoriteCommentDTO[]) => FavoriteCommentDTO[]) => void;
  reader: WordCraftReader | null;
  unplaced: Set<string>;
  /** A fragment handed over when the reader started a comment with WordCraft's own command. */
  pendingAnchor: { anchor: CommentAnchor | null; at: number } | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const [body, setBody] = useState("");
  const [anchor, setAnchor] = useState<CommentAnchor | null>(null);
  const [busy, setBusy] = useState(false);
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [reporting, setReporting] = useState<FavoriteCommentDTO | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const threads = useMemo(() => {
    const top = comments.filter((c) => !c.parentId);
    return top.map((t) => ({ ...t, replies: comments.filter((c) => c.parentId === t.id) }));
  }, [comments]);

  useEffect(() => {
    if (!pendingAnchor) return;
    setAnchor(pendingAnchor.anchor);
    box.current?.focus();
  }, [pendingAnchor]);

  const captureSelection = async () => {
    if (!reader) return;
    const sel = await reader.selection().catch(() => null);
    if (sel) setAnchor(sel);
  };

  const post = async (payload: { body: string; anchor?: CommentAnchor | null; parentId?: string }) => {
    return api<FavoriteCommentDTO>(`/api/favorites/${ownerId}/${docId}/comments`, { method: "POST", json: payload });
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    try {
      const c = await post({ body, anchor });
      setComments((list) => [...list, c]);
      if (c.anchor) void reader?.addComment(c.id, c.anchor, c.body);
      setBody("");
      setAnchor(null);
    } catch (err) {
      toast.error(`No se pudo publicar el comentario: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const submitReply = async (e: FormEvent, threadId: string) => {
    e.preventDefault();
    if (!reply.trim()) return;
    setBusy(true);
    try {
      const c = await post({ body: reply, parentId: threadId });
      setComments((list) => [...list, c]);
      setReply("");
      setReplyTo(null);
    } catch (err) {
      toast.error(`No se pudo publicar la respuesta: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (c: FavoriteCommentDTO) => {
    if (!window.confirm(c.parentId ? "¿Borrar esta respuesta?" : "¿Borrar este comentario y sus respuestas?")) return;
    try {
      await api(`/api/favorites/comments/${c.id}`, { method: "DELETE" });
      setComments((list) => list.filter((x) => x.id !== c.id && x.parentId !== c.id));
      if (!c.parentId) void reader?.removeComment(c.id);
    } catch (err) {
      toast.error(`No se pudo borrar: ${errorMessage(err)}`);
    }
  };

  const Item = ({ c }: { c: FavoriteCommentDTO }) => (
    <div className="cmt" data-testid="comment">
      <div className="cmt__head">
        <Avatar profile={{ displayName: c.author.name, avatarUrl: c.author.avatarUrl, hasOwnAvatar: false }} size={26} />
        <span className="cmt__who">
          <strong>{c.author.name}</strong>
          <time dateTime={new Date(c.createdAt).toISOString()}>{when(c.createdAt)}</time>
        </span>
        {!c.mine && (
          <button type="button" className="cmt__delete cmt__report" onClick={() => setReporting(c)} title="Reportar" aria-label="Reportar comentario">
            ⚑
          </button>
        )}
        {c.canDelete && (
          <button type="button" className="cmt__delete" onClick={() => void remove(c)} title="Borrar" aria-label="Borrar comentario">
            ×
          </button>
        )}
      </div>
      {c.anchor && <Quote anchor={c.anchor} unplaced={unplaced.has(c.id)} onReveal={() => void reader?.reveal(c.anchor!)} />}
      <p className="cmt__body">{c.body}</p>
    </div>
  );

  return (
    <aside className="reader-panel" aria-label="Comentarios">
      <div className="reader-panel__head">
        <h2>Comentarios</h2>
        <button type="button" className="btn btn--icon" onClick={onClose} aria-label="Ocultar comentarios" title="Ocultar comentarios">×</button>
      </div>
      <form className="cmt-new" onSubmit={submit}>
        <textarea
          ref={box}
          rows={3}
          value={body}
          maxLength={2000}
          placeholder="Escribí un comentario…"
          onChange={(e) => setBody(e.target.value)}
          onFocus={() => void captureSelection()}
          aria-label="Nuevo comentario"
        />
        <div className="cmt-new__about">
          {anchor ? (
            <>
              <span className="cmt-new__label">Sobre</span>
              <span className="cmt-quote cmt-quote--static" title={anchor.quote}>«{anchor.quote}»</span>
              <button type="button" className="cmt-new__clear" onClick={() => setAnchor(null)} title="Comentar el documento en general" aria-label="Quitar el fragmento">×</button>
            </>
          ) : (
            <span className="cmt-new__hint">Sobre todo el documento. Para comentar una parte, seleccionala en la hoja y volvé acá.</span>
          )}
        </div>
        <div className="cmt-new__actions">
          <button type="submit" className="btn btn--primary btn--small" disabled={busy || !body.trim()}>Comentar</button>
        </div>
      </form>
      <div className="cmt-list">
        {threads.length === 0 && <p className="cmt-empty">Todavía no hay comentarios.</p>}
        {threads.map((t) => (
          <div className="cmt-thread" key={t.id}>
            <Item c={t} />
            {t.replies.map((r) => (
              <div className="cmt-reply" key={r.id}>
                <Item c={r} />
              </div>
            ))}
            {replyTo === t.id ? (
              <form className="cmt-reply cmt-reply--form" onSubmit={(e) => void submitReply(e, t.id)}>
                <textarea rows={2} value={reply} maxLength={2000} autoFocus placeholder="Escribí una respuesta…" onChange={(e) => setReply(e.target.value)} aria-label="Respuesta" />
                <div className="cmt-new__actions">
                  <button type="button" className="btn btn--small" onClick={() => setReplyTo(null)}>Cancelar</button>
                  <button type="submit" className="btn btn--primary btn--small" disabled={busy || !reply.trim()}>Responder</button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="cmt-reply-btn"
                onClick={() => {
                  setReplyTo(t.id);
                  setReply("");
                }}
              >
                Responder
              </button>
            )}
          </div>
        ))}
      </div>
      <ReportDialog
        open={!!reporting}
        targetId={reporting?.author.id ?? ""}
        commentId={reporting?.id}
        name={reporting?.author.name ?? ""}
        onClose={() => setReporting(null)}
        onBlocked={() => {
          // Their comments stop showing once the page is opened again; hide them now.
          const blocked = reporting?.author.id;
          for (const x of comments) if (x.author.id === blocked && !x.parentId) void reader?.removeComment(x.id);
          setComments((list) => list.filter((x) => x.author.id !== blocked));
        }}
      />
    </aside>
  );
}
