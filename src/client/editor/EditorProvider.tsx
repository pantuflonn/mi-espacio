"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { DocumentDTO } from "@/shared/types";
import { ApiError, api, errorMessage } from "../api";
import { useToast } from "../components/Toasts";
import { pageHost, syncEditorTheme, type HostMessage } from "./pageHost";
import { getPendingEntry, sync } from "./sync";
import { systemFontLoader, type WordcraftPageApi } from "./systemFonts";

/**
 * The bridge between the app and WordCraft (v0.16.0), in either of its host modes:
 *
 * - **page** (default, WordCraft's Page Host Mode): WordCraft runs in this document, on a canvas the
 *   app gives it (`pageHost.ts`); messages are DOM `CustomEvent`s on that canvas. One WordCraft
 *   serves the whole visit, so opening the next document is instant.
 * - **iframe** (fallback, `WORDCRAFT_EMBED=iframe`): a same-origin <iframe> with `?host=parent`;
 *   messages go with `postMessage`. Each document gets a fresh editor.
 *
 * Either way the messages are the same: the app sends the document with `wordcraft:open`,
 * WordCraft hands every save back with `wordcraft:save`, reports unsaved changes with
 * `wordcraft:dirty` and a failed start with `wordcraft:failed`. The patched build
 * (wordcraft/README.md) also saves by itself after a pause, says so with `wordcraft:autosave`, and
 * saves at once on `wordcraft:flush`.
 *
 * The editor stays alive while you browse the rest of the app (it is only hidden), so coming back
 * to the document continues exactly where you were. Opening another document closes this one
 * first (after its last save).
 *
 * Someone's showcase document opens **read-only** (`openReadOnly`): the app tells the editor
 * with `wordcraft:viewonly` before `wordcraft:open` (the patched build then protects it with
 * Restrict Editing › Read only and keeps AutoSave off), registers no editing session and never
 * stores anything the editor hands back. The server has no way to save it either.
 */

export type EditorPhase = "checking" | "busy-elsewhere" | "loading" | "ready" | "failed";

export interface ActiveEditor {
  docId: string;
  doc: DocumentDTO;
  session: string;
  phase: EditorPhase;
  error?: string;
  /** WordCraft has changes it hasn't handed over yet. */
  editorDirty: boolean;
  /** null until known: whether this WordCraft build saves by itself. */
  autosave: boolean | null;
  otherEditor?: { label: string; since: number } | null;
  takenOver?: string | null;
  newerVersionElsewhere?: boolean;
  notice?: string | null;
  /** Someone's showcase document, open for reading only. */
  readOnly?: { ownerId: string; ownerName: string; docId: string } | null;
}

export type EditorEmbed = "page" | "iframe";

interface EditorContextValue {
  active: ActiveEditor | null;
  embed: EditorEmbed;
  retry(): Promise<void>;
  open(docId: string): Promise<void>;
  openReadOnly(ownerId: string, docId: string): Promise<void>;
  openAnyway(): Promise<void>;
  close(opts?: { force?: boolean }): Promise<boolean>;
  /**
   * The open document was deleted (by itself or with its folder): let it go without saving, so
   * nothing keeps pointing at it (the sidebar's «✎ …» link, pending uploads).
   */
  forget(match: { docId?: string; folderId?: string }): void;
  flush(): Promise<boolean>;
  setSlot(el: HTMLElement | null): void;
  dismissNotice(): void;
}

const EditorContext = createContext<EditorContextValue | null>(null);

export function useEditor(): EditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error("useEditor fuera de EditorProvider");
  return ctx;
}

const READY_TIMEOUT_MS = 120_000;
const HEARTBEAT_MS = 20_000;
/** After opening a document, WordCraft lays it out before it can say which fonts it is missing. */
const FONTS_AFTER_OPEN_MS = 1500;
/**
 * After a save, the document's missing fonts are asked for again only after a paste or this long
 * (`font.missing` goes through the whole document, and a save already stopped the editor a moment).
 */
const FONTS_AFTER_SAVE_EVERY_MS = 60_000;

function newSession(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

function deviceLabel(): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "navegador";
  const os = /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Linux/.test(ua) ? "Linux" : "";
  return `${browser}${os ? ` en ${os}` : ""}`;
}

export function downloadBytes(bytes: ArrayBuffer, name: string) {
  const url = URL.createObjectURL(new Blob([bytes]));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function currentTheme(): "light" | "dark" | "system" {
  const t = document.documentElement.dataset.themePref;
  return t === "light" || t === "dark" ? t : "system";
}

export function EditorProvider({
  children,
  authorName,
  autosaveMs,
  embed,
}: {
  children: ReactNode;
  authorName: string;
  autosaveMs: number;
  embed: EditorEmbed;
}) {
  const router = useRouter();
  const toast = useToast();
  const [active, setActive] = useState<ActiveEditor | null>(null);
  const activeRef = useRef<ActiveEditor | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [slot, setSlotEl] = useState<HTMLElement | null>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  /** The name WordCraft knows the document by: what we sent with `wordcraft:open`. */
  const openedName = useRef<string>("");
  const baseVersion = useRef<number>(0);
  const pendingDoc = useRef<string | null>(null);
  const waiters = useRef<Array<() => void>>([]);
  /** Installs in WordCraft the fonts of this PC that its documents ask for (local version). */
  const fonts = useMemo(
    () =>
      systemFontLoader(() => {
        const w = (embed === "page" ? window : iframeRef.current?.contentWindow) as (Window & { wordcraft?: WordcraftPageApi }) | null | undefined;
        return w?.wordcraft && typeof w.wordcraft.execute === "function" ? w.wordcraft : null;
      }),
    // A new iframe is a new WordCraft, without the fonts the previous one got.
    [embed, frameKey],
  );
  /** `performance.now()` of the last check for missing fonts after a save. */
  const lastFontCheck = useRef(0);
  const fontsRef = useRef(fonts);
  fontsRef.current = fonts;

  const update = useCallback((patch: Partial<ActiveEditor> | ((a: ActiveEditor) => Partial<ActiveEditor>)) => {
    const cur = activeRef.current;
    if (!cur) return;
    const next = { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) };
    activeRef.current = next;
    setActive(next);
  }, []);

  /** Sends a host message to WordCraft, by `postMessage` (iframe) or as a `CustomEvent` (page). */
  const post = useCallback(
    (message: Record<string, unknown>, transfer?: Transferable[]) => {
      if (embed === "page") {
        const { type, ...detail } = message;
        pageHost().send(String(type), detail);
      } else {
        iframeRef.current?.contentWindow?.postMessage(message, window.location.origin, transfer ?? []);
      }
    },
    [embed],
  );

  // ---- position the iframe over the page's slot (or hide it, keeping it alive) ----
  const setSlot = useCallback((el: HTMLElement | null) => setSlotEl(el), []);
  useEffect(() => {
    if (!slot) return;
    const measure = () => setRect(slot.getBoundingClientRect());
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(slot);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [slot]);

  // ---- open ----
  const sendDocumentRef = useRef<() => Promise<void>>(async () => undefined);
  const startFrame = useCallback(
    (doc: DocumentDTO, session: string, otherEditor: ActiveEditor["otherEditor"], readOnly: ActiveEditor["readOnly"] = null) => {
      const host = embed === "page" ? pageHost() : null;
      const next: ActiveEditor = {
        docId: doc.id,
        doc,
        session,
        phase: "loading",
        editorDirty: false,
        autosave: host ? host.autosave : null,
        otherEditor,
        notice: null,
        readOnly,
      };
      activeRef.current = next;
      setActive(next);
      openedName.current = doc.fileName;
      baseVersion.current = doc.contentVersion;
      if (!host) {
        syncEditorTheme(currentTheme());
        setFrameKey((k) => k + 1);
        return;
      }
      if (host.state === "ready") {
        // WordCraft is already running: hand it the document now (it closes the previous one).
        void sendDocumentRef.current();
      } else if (host.state === "failed") {
        update({ phase: "failed", error: `WordCraft no pudo iniciar: ${host.error}` });
      } else {
        syncEditorTheme(currentTheme());
        void host.start({ author: authorName, autosaveMs });
      }
    },
    [authorName, autosaveMs, embed, update],
  );

  const releaseRemote = useCallback((docId: string, session: string) => {
    void fetch(`/api/documents/${docId}/editing`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session }),
      keepalive: true,
    }).catch(() => undefined);
  }, []);

  /** Waits until WordCraft has handed over its changes (or `ms` passed). */
  const waitClean = useCallback((ms: number) => {
    return new Promise<boolean>((resolve) => {
      if (!activeRef.current?.editorDirty) return resolve(true);
      const timer = setTimeout(() => resolve(!activeRef.current?.editorDirty), ms);
      waiters.current.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }, []);

  const flush = useCallback(async () => {
    const cur = activeRef.current;
    if (!cur || cur.phase !== "ready" || cur.readOnly) return true;
    if (!cur.editorDirty) return true;
    post({ type: "wordcraft:flush" });
    return waitClean(cur.autosave ? 8000 : 400);
  }, [post, waitClean]);

  const close = useCallback(
    async (opts?: { force?: boolean }) => {
      const cur = activeRef.current;
      if (!cur) return true;
      const clean = await flush();
      if (!clean && !opts?.force) {
        const ok = window.confirm(
          cur.autosave
            ? "El editor todavía no entregó los últimos cambios. ¿Cerrar igualmente? Se perderán los cambios no guardados."
            : "Hay cambios sin guardar en el editor (esta versión de WordCraft no guarda sola: usá Ctrl+S). ¿Cerrar sin guardar?",
        );
        if (!ok) return false;
      }
      if (!cur.readOnly) releaseRemote(cur.docId, cur.session);
      activeRef.current = null;
      setActive(null);
      // The iframe goes; the in-page editor stays (hidden) for the next document.
      if (embed === "iframe") setFrameKey((k) => k + 1);
      return true;
    },
    [embed, flush, releaseRemote],
  );

  const forget = useCallback(
    (match: { docId?: string; folderId?: string }) => {
      const cur = activeRef.current;
      if (!cur || cur.readOnly) return;
      const hit = (match.docId && cur.docId === match.docId) || (match.folderId && cur.doc.folderId === match.folderId);
      if (!hit) return;
      releaseRemote(cur.docId, cur.session);
      void sync.discard(cur.docId).catch(() => undefined);
      activeRef.current = null;
      setActive(null);
      waiters.current.splice(0).forEach((w) => w());
      if (embed === "iframe") setFrameKey((k) => k + 1);
    },
    [embed, releaseRemote],
  );

  const open = useCallback(
    async (docId: string) => {
      const cur = activeRef.current;
      if (cur && cur.docId === docId) return;
      if (cur && !(await close())) {
        router.replace(`/documento/${cur.docId}`);
        return;
      }
      pendingDoc.current = docId;
      const session = newSession();
      const placeholder: ActiveEditor = {
        docId,
        doc: { id: docId } as DocumentDTO,
        session,
        phase: "checking",
        editorDirty: false,
        autosave: null,
      };
      activeRef.current = placeholder;
      setActive(placeholder);
      try {
        const state = await api<{ doc: DocumentDTO; otherEditor: ActiveEditor["otherEditor"] }>(`/api/documents/${docId}/editing`, {
          method: "POST",
          json: { session, label: deviceLabel(), takeOver: false },
        });
        if (pendingDoc.current !== docId) return;
        if (!state.doc.editable) {
          activeRef.current = null;
          setActive(null);
          return;
        }
        if (state.otherEditor) {
          update({ doc: state.doc, phase: "busy-elsewhere", otherEditor: state.otherEditor });
          return;
        }
        startFrame(state.doc, session, null);
      } catch (e) {
        if (pendingDoc.current !== docId) return;
        update({ phase: "failed", error: errorMessage(e) });
      }
    },
    [close, router, startFrame, update],
  );

  /** Someone's showcase document, for reading: no editing session, nothing is ever saved. */
  const openReadOnly = useCallback(
    async (ownerId: string, docId: string) => {
      const key = `view:${ownerId}:${docId}`;
      const cur = activeRef.current;
      if (cur && cur.docId === key) return;
      if (cur && !(await close())) {
        router.replace(cur.readOnly ? `/perfil/${cur.readOnly.ownerId}/leer/${cur.readOnly.docId}` : `/documento/${cur.docId}`);
        return;
      }
      pendingDoc.current = key;
      const placeholder: ActiveEditor = { docId: key, doc: { id: key } as DocumentDTO, session: newSession(), phase: "checking", editorDirty: false, autosave: null };
      activeRef.current = placeholder;
      setActive(placeholder);
      try {
        const meta = await api<{ id: string; title: string; ext: string; ownerName: string; updatedAt: number }>(`/api/people/${ownerId}/showcase/${docId}`);
        if (pendingDoc.current !== key) return;
        const doc = {
          id: key,
          folderId: "",
          title: meta.title,
          ext: meta.ext,
          fileName: `${meta.title}.${meta.ext}`,
          size: 0,
          editable: true,
          kind: "text",
          keepsFormatting: true,
          contentVersion: 0,
          hasCover: false,
          coverVersion: null,
          createdAt: meta.updatedAt,
          updatedAt: meta.updatedAt,
          contentUpdatedAt: meta.updatedAt,
          lastOpenedAt: null,
        } satisfies DocumentDTO;
        startFrame(doc, placeholder.session, null, { ownerId, ownerName: meta.ownerName, docId });
      } catch (e) {
        if (pendingDoc.current !== key) return;
        update({ phase: "failed", error: errorMessage(e) });
      }
    },
    [close, router, startFrame, update],
  );

  const openAnyway = useCallback(async () => {
    const cur = activeRef.current;
    if (!cur || cur.phase !== "busy-elsewhere") return;
    try {
      const state = await api<{ doc: DocumentDTO }>(`/api/documents/${cur.docId}/editing`, {
        method: "POST",
        json: { session: cur.session, label: deviceLabel(), takeOver: true },
      });
      startFrame(state.doc, cur.session, cur.otherEditor ?? null);
    } catch (e) {
      update({ phase: "failed", error: errorMessage(e) });
    }
  }, [startFrame, update]);

  // ---- messages from WordCraft ----
  const sendDocument = useCallback(async () => {
    const cur = activeRef.current;
    if (!cur) return;
    try {
      let bytes: ArrayBuffer;
      let notice: string | null = null;
      if (cur.readOnly) {
        const res = await fetch(`/api/people/${cur.readOnly.ownerId}/showcase/${cur.readOnly.docId}/content`, { credentials: "same-origin" });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string };
          throw new ApiError(res.status, "content", body.message ?? `No se pudo abrir el documento (${res.status})`);
        }
        bytes = await res.arrayBuffer();
        openedName.current = cur.doc.fileName;
        post({ type: "wordcraft:viewonly", value: true });
        post({ type: "wordcraft:open", name: cur.doc.fileName, bytes }, [bytes]);
        update({ phase: "ready", notice: null });
        setTimeout(() => void fontsRef.current.load(), FONTS_AFTER_OPEN_MS);
        return;
      }
      const pending = await getPendingEntry(cur.docId).catch(() => undefined);
      if (pending) {
        // Work saved in this browser but not yet in Drive (a closed tab, no connection): it is newer.
        bytes = pending.bytes.slice(0);
        baseVersion.current = pending.baseVersion;
        notice = "Se recuperaron cambios guardados en este navegador que todavía no se habían guardado. Se están guardando ahora.";
        sync.kick(cur.docId);
      } else {
        const res = await fetch(`/api/documents/${cur.docId}/content`, { credentials: "same-origin" });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { message?: string };
          throw new ApiError(res.status, "content", body.message ?? `No se pudo descargar el documento (${res.status})`);
        }
        baseVersion.current = Number(res.headers.get("x-content-version")) || cur.doc.contentVersion;
        bytes = await res.arrayBuffer();
      }
      openedName.current = cur.doc.fileName;
      post({ type: "wordcraft:viewonly", value: false });
      post({ type: "wordcraft:open", name: cur.doc.fileName, bytes }, [bytes]);
      update({ phase: "ready", notice });
      setTimeout(() => void fontsRef.current.load(), FONTS_AFTER_OPEN_MS);
    } catch (e) {
      update({ phase: "failed", error: errorMessage(e) });
    }
  }, [post, update]);
  sendDocumentRef.current = sendDocument;

  const handleSave = useCallback(
    async (name: string, saveAs: boolean, bytes: ArrayBuffer) => {
      const cur = activeRef.current;
      if (!cur) return;
      if (cur.readOnly) {
        // Someone else's document: nothing is stored, here or anywhere.
        update({ editorDirty: false, notice: "Este documento es de solo lectura: los cambios no se guardan." });
        return;
      }
      if (!saveAs && name === openedName.current) {
        try {
          await sync.enqueue({ docId: cur.docId, fileName: name, bytes, baseVersion: baseVersion.current, editorSession: cur.session, savedAt: Date.now() });
        } catch (e) {
          // IndexedDB unavailable (private mode, disk full): don't lose the file.
          toast.error(`No se pudo guardar localmente (${errorMessage(e)}). Se descarga una copia.`);
          downloadBytes(bytes, name);
        }
        return;
      }
      if (saveAs) {
        // Save As / export to a format that keeps everything: a new document in the same folder, and the editor now works on it.
        try {
          const created = await api<DocumentDTO>(`/api/folders/${cur.doc.folderId}/upload`, {
            method: "POST",
            headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(name) },
            body: bytes,
          });
          releaseRemote(cur.docId, cur.session);
          await api(`/api/documents/${created.id}/editing`, { method: "POST", json: { session: cur.session, label: deviceLabel(), takeOver: true } }).catch(() => undefined);
          openedName.current = name;
          baseVersion.current = created.contentVersion;
          update({
            docId: created.id,
            doc: created,
            notice: `Guardado como “${created.fileName}” en la carpeta (y descargado a tu PC). Seguís editando ese documento; el original no cambió.`,
          });
          downloadBytes(bytes, name);
          router.replace(`/documento/${created.id}`);
        } catch (e) {
          toast.error(`No se pudo crear “${name}” en la carpeta (${errorMessage(e)}). Se descarga una copia.`);
          downloadBytes(bytes, name);
        }
        return;
      }
      // An export that is only a copy (PDF, page image, Markdown, text): stored next to the document.
      try {
        const exported = await api<DocumentDTO>(`/api/documents/${cur.docId}/export?fileName=${encodeURIComponent(name)}`, {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: bytes,
        });
        toast.info(`Exportado “${exported.fileName}”: quedó en la carpeta ${cur.doc.folderName ?? ""} y se descargó a tu PC.`);
        downloadBytes(bytes, name);
      } catch (e) {
        toast.error(`No se pudo guardar la exportación en la carpeta (${errorMessage(e)}). Se descarga.`);
        downloadBytes(bytes, name);
      }
    },
    [releaseRemote, router, toast, update],
  );

  /** One message from WordCraft, whichever way it came. */
  const onHostMessage = useCallback(
    (data: HostMessage) => {
      switch (data.type) {
        case "wordcraft:ready":
          if (embed === "iframe") {
            setTimeout(() => {
              if (activeRef.current && activeRef.current.autosave === null) update({ autosave: false });
            }, 2000);
          }
          // The default fonts first (Aptos, if this PC has it): the document then opens without
          // WordCraft's "missing fonts" box, which would keep the keyboard until closed.
          void fontsRef.current.preload().then(() => {
            if (activeRef.current?.phase === "loading") void sendDocument();
          });
          break;
        case "wordcraft:autosave":
          update({ autosave: true });
          break;
        case "wordcraft:autosave-unknown":
          update({ autosave: false });
          break;
        case "wordcraft:dirty": {
          const dirty = !!data.dirty && !activeRef.current?.readOnly;
          update({ editorDirty: dirty });
          if (!dirty) {
            const w = waiters.current;
            waiters.current = [];
            w.forEach((f) => f());
          }
          break;
        }
        case "wordcraft:save": {
          const raw = data.bytes;
          const bytes = raw instanceof ArrayBuffer ? raw : ArrayBuffer.isView(raw) ? (raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer) : null;
          if (bytes && typeof data.name === "string" && activeRef.current) {
            // A Save of the document hands everything over. WordCraft keeps a .txt/.md "dirty" after
            // saving it (that format can't keep formatting), so the save itself is what counts here.
            if (!data.saveAs && data.name === openedName.current) {
              update({ editorDirty: false });
              const w = waiters.current;
              waiters.current = [];
              w.forEach((f) => f());
            }
            void handleSave(data.name, !!data.saveAs, bytes);
            // Text pasted since may be in a font WordCraft doesn't have yet (typed text rarely is).
            const now = performance.now();
            const pasted = embed === "page" ? pageHost().lastPaste : now;
            if (pasted > lastFontCheck.current || now - lastFontCheck.current > FONTS_AFTER_SAVE_EVERY_MS) {
              lastFontCheck.current = now;
              void fontsRef.current.load();
            }
          }
          break;
        }
        case "wordcraft:failed":
          update({ phase: "failed", error: `WordCraft no pudo iniciar: ${String(data.error ?? "error desconocido")}. Hace falta un navegador con WebGPU o WebGL2.` });
          break;
      }
    },
    [embed, handleSave, sendDocument, update],
  );
  const onHostMessageRef = useRef(onHostMessage);
  onHostMessageRef.current = onHostMessage;

  // Messages: CustomEvents on the canvas (page) or postMessage from the iframe.
  useEffect(() => {
    if (embed === "page") return pageHost().subscribe((m) => onHostMessageRef.current(m));
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || !iframeRef.current || ev.source !== iframeRef.current.contentWindow) return;
      const data = ev.data as HostMessage | null;
      if (!data || typeof data.type !== "string" || !data.type.startsWith("wordcraft:")) return;
      onHostMessageRef.current(data);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [embed]);

  useEffect(() => {
    if (active?.phase !== "loading") return;
    const t = setTimeout(() => {
      if (activeRef.current?.phase === "loading") {
        update({ phase: "failed", error: "El editor no terminó de cargar. Puede que tu navegador no tenga WebGPU ni WebGL2, o que la conexión sea lenta." });
      }
    }, READY_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [active?.phase, update]);

  // ---- keep in step with saves and other sessions ----
  useEffect(() => {
    const onSaved = (docId: string, doc: DocumentDTO) => {
      if (activeRef.current?.docId !== docId) return;
      baseVersion.current = Math.max(baseVersion.current, doc.contentVersion);
      update((a) => ({ doc: { ...a.doc, ...doc }, newerVersionElsewhere: false }));
    };
    const onConflict = (docId: string, copy: DocumentDTO) => {
      const cur = activeRef.current;
      if (!cur || cur.docId !== docId) return;
      releaseRemote(docId, cur.session);
      void api(`/api/documents/${copy.id}/editing`, { method: "POST", json: { session: cur.session, label: deviceLabel(), takeOver: true } }).catch(() => undefined);
      baseVersion.current = copy.contentVersion;
      update({
        docId: copy.id,
        doc: copy,
        newerVersionElsewhere: false,
        notice: `Había una versión más nueva del documento original. Para no pisarla, tus cambios se guardaron como “${copy.title}” y seguís editando esa copia.`,
      });
      router.replace(`/documento/${copy.id}`);
    };
    sync.onSaved.add(onSaved);
    sync.onConflict.add(onConflict);
    return () => {
      sync.onSaved.delete(onSaved);
      sync.onConflict.delete(onConflict);
    };
  }, [releaseRemote, router, update]);

  useEffect(() => {
    if (!active || active.phase !== "ready" || active.readOnly) return;
    const beat = async () => {
      const cur = activeRef.current;
      if (!cur) return;
      try {
        const r = await api<{ takenOver: boolean; label: string | null; contentVersion: number }>(`/api/documents/${cur.docId}/editing`, {
          method: "PUT",
          json: { session: cur.session },
        });
        const newer = r.contentVersion > baseVersion.current && !sync.hasPending(cur.docId);
        update({ takenOver: r.takenOver ? (r.label ?? "otra sesión") : null, newerVersionElsewhere: newer });
      } catch (e) {
        // Deleted meanwhile (another tab, another device): let it go. Offline: the next beat tries again.
        if (e instanceof ApiError && e.status === 404) forget({ docId: cur.docId });
      }
    };
    const t = setInterval(beat, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [active?.phase, active?.docId, active, update, forget]);

  // ---- safety net: changes the editor still holds after the pause are asked for ----
  // If WordCraft reports unsaved changes and no save follows within the autosave pause plus a
  // margin, ask for them (`wordcraft:flush`). Covers editor builds that miss an edit. Never while
  // the person is typing: a save serializes the whole document and stops the editor a moment
  // (with a few MB of pictures, long enough to notice), and WordCraft saves by itself at the pause.
  const phase = active?.phase;
  const dirty = !!active?.editorDirty;
  const autosaveKnown = active?.autosave;
  const readOnly = !!active?.readOnly;
  useEffect(() => {
    if (phase !== "ready" || !dirty || autosaveKnown === false || readOnly) return;
    const quiet = autosaveMs + 3000;
    let asked = performance.now();
    const t = setInterval(() => {
      if (!activeRef.current?.editorDirty) return;
      const now = performance.now();
      const typed = embed === "page" ? pageHost().lastInput : 0;
      if (now - typed < quiet || now - asked < quiet) return;
      asked = now;
      post({ type: "wordcraft:flush" });
    }, 1000);
    return () => clearInterval(t);
  }, [phase, dirty, autosaveKnown, readOnly, autosaveMs, post, embed]);

  // ---- the app's theme changed: the running editor follows (patched build; others ignore it) ----
  useEffect(() => {
    const onTheme = (e: Event) => {
      const theme = (e as CustomEvent).detail as string;
      syncEditorTheme(theme === "dark" || theme === "light" ? theme : "system");
      if (embed === "page" ? pageHost().state === "ready" : !!iframeRef.current) post({ type: "wordcraft:theme", theme });
    };
    window.addEventListener("mi-espacio:theme", onTheme);
    return () => window.removeEventListener("mi-espacio:theme", onTheme);
  }, [embed, post]);

  // ---- leaving the page ----
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && activeRef.current?.editorDirty) post({ type: "wordcraft:flush" });
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (activeRef.current?.editorDirty || sync.hasPending()) {
        if (activeRef.current?.editorDirty) post({ type: "wordcraft:flush" });
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const onPageHide = () => {
      const cur = activeRef.current;
      if (cur && !cur.readOnly) releaseRemote(cur.docId, cur.session);
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [post, releaseRemote]);

  /** After a failure: a fresh iframe, or (in-page editor, which can't restart) reloading the page. */
  const retry = useCallback(async () => {
    const cur = activeRef.current;
    if (embed === "page" && pageHost().state === "failed") {
      window.location.reload();
      return;
    }
    const docId = cur?.docId;
    const readOnly = cur?.readOnly;
    await close({ force: true });
    if (readOnly) await openReadOnly(readOnly.ownerId, readOnly.docId);
    else if (docId) await open(docId);
  }, [close, embed, open, openReadOnly]);

  const value = useMemo<EditorContextValue>(
    () => ({ active, embed, retry, open, openReadOnly, openAnyway, close, forget, flush, setSlot, dismissNotice: () => update({ notice: null }) }),
    [active, embed, retry, open, openReadOnly, openAnyway, close, forget, flush, setSlot, update],
  );

  const showFrame = !!active && (active.phase === "loading" || active.phase === "ready");
  const visible = showFrame && !!slot && !!rect;

  // The in-page editor follows the editor area of the document page, and hides elsewhere.
  useEffect(() => {
    if (embed !== "page") return;
    pageHost().place(visible && rect ? rect : null);
  }, [embed, visible, rect]);
  const src = `/wordcraft/index.html?host=parent&autosave=${autosaveMs}&author=${encodeURIComponent(authorName)}`;

  return (
    <EditorContext.Provider value={value}>
      {children}
      {embed === "iframe" && showFrame && (
        <iframe
          key={frameKey}
          ref={iframeRef}
          src={src}
          title={`Editor: ${active?.doc.fileName ?? ""}`}
          allow="clipboard-read; clipboard-write; fullscreen"
          className="editor-frame"
          style={
            visible && rect
              ? { top: rect.top, left: rect.left, width: rect.width, height: rect.height }
              : { top: 0, left: 0, width: rect?.width ?? 1200, height: rect?.height ?? 800, visibility: "hidden", pointerEvents: "none" }
          }
          aria-hidden={!visible}
          tabIndex={visible ? 0 : -1}
        />
      )}
    </EditorContext.Provider>
  );
}
