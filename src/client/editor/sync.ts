"use client";

import { useSyncExternalStore } from "react";
import type { DocumentDTO } from "@/shared/types";
import { ApiError, api } from "../api";
import { getEntry, listEntries, putEntry, removeEntryIf, deleteEntry, type OutboxEntry } from "./outbox";

/**
 * Uploads what the editor saved, from the outbox to the server (and on to Google Drive):
 * - one upload at a time per document, always the newest content (older saves are coalesced);
 * - retries with backoff while the network or Drive is down, and again when the browser is back online;
 * - on a conflict (a newer version exists) it never overwrites: the work becomes a new document
 *   ("copia en conflicto") next to the original, and the editor is told to continue on that copy;
 * - entries left from an earlier visit (a closed tab, a crash) are uploaded on the next start.
 */

export type SyncStatus = "saved" | "pending" | "saving" | "retrying" | "offline" | "conflict" | "error" | "auth";

export interface DocSyncState {
  status: SyncStatus;
  message?: string;
  lastSavedAt?: number;
  nextRetryAt?: number;
  version?: number;
}

type Listener = () => void;

class SyncManager {
  private states = new Map<string, DocSyncState>();
  private listeners = new Set<Listener>();
  private running = new Set<string>();
  private rerun = new Set<string>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private snapshot: Record<string, DocSyncState> = {};
  private started = false;
  /** The newest version Drive confirmed for each document in this tab. */
  private confirmed = new Map<string, number>();
  private locks = new Map<string, Promise<unknown>>();

  /** Outbox bookkeeping for one document runs one step at a time (a save arriving while an upload ends). */
  private withLock<T>(docId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(docId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(docId, run.catch(() => undefined));
    return run;
  }

  /** Told when a save reached Drive (new version). */
  onSaved = new Set<(docId: string, doc: DocumentDTO) => void>();
  /** Told when a document's work was kept as a conflict copy; the editor continues on `copy`. */
  onConflict = new Set<(docId: string, copy: DocumentDTO, reason: string) => void>();

  start() {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    window.addEventListener("online", () => this.retryAll());
    void this.retryAll();
  }

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getSnapshot = () => this.snapshot;

  private set(docId: string, patch: Partial<DocSyncState>) {
    const next = { ...(this.states.get(docId) ?? { status: "saved" as const }), ...patch };
    this.states.set(docId, next);
    this.snapshot = Object.fromEntries(this.states);
    this.listeners.forEach((l) => l());
  }

  state(docId: string): DocSyncState | undefined {
    return this.states.get(docId);
  }

  /** Documents with content not yet in Drive. */
  pendingCount(): number {
    return [...this.states.values()].filter((s) => s.status !== "saved").length;
  }

  hasPending(docId?: string): boolean {
    if (docId) {
      const s = this.states.get(docId);
      return !!s && s.status !== "saved";
    }
    return this.pendingCount() > 0;
  }

  /** Keeps a save safely in the browser, then uploads it. */
  async enqueue(entry: Omit<OutboxEntry, "attempts">) {
    await this.withLock(entry.docId, async () => {
      const previous = await getEntry(entry.docId);
      // A queued save not yet uploaded was based on the same confirmed version.
      const baseVersion = Math.max(entry.baseVersion, previous?.baseVersion ?? 0, this.confirmed.get(entry.docId) ?? 0);
      await putEntry({ ...entry, baseVersion, attempts: 0 });
    });
    this.set(entry.docId, { status: "pending", message: undefined });
    this.kick(entry.docId);
  }

  async retryAll() {
    let entries: OutboxEntry[] = [];
    try {
      entries = await listEntries();
    } catch (e) {
      console.warn("outbox unavailable", e);
      return;
    }
    for (const e of entries) {
      if (!this.states.has(e.docId)) this.set(e.docId, { status: "pending" });
      this.kick(e.docId);
    }
  }

  /** Uploads this document's newest pending content now. */
  kick(docId: string) {
    const timer = this.timers.get(docId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(docId);
    }
    if (this.running.has(docId)) {
      this.rerun.add(docId);
      return;
    }
    this.running.add(docId);
    void this.drain(docId).finally(() => {
      this.running.delete(docId);
      if (this.rerun.delete(docId)) this.kick(docId);
    });
  }

  private async drain(docId: string) {
    for (;;) {
      const entry = await getEntry(docId);
      if (!entry) {
        const s = this.states.get(docId);
        if (s && s.status !== "saved" && s.status !== "conflict") this.set(docId, { status: "saved", message: undefined });
        return;
      }
      const done = await this.upload(entry);
      if (!done) return;
    }
  }

  /** One upload. Returns true when the entry was dealt with and the next one may go. */
  private async upload(entry: OutboxEntry): Promise<boolean> {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.set(entry.docId, { status: "offline", message: "Sin conexión: los cambios están guardados en este navegador" });
      return false;
    }
    this.set(entry.docId, { status: "saving", message: undefined });
    const q = new URLSearchParams({ baseVersion: String(entry.baseVersion), fileName: entry.fileName, session: entry.editorSession });
    try {
      const doc = await api<DocumentDTO>(`/api/documents/${entry.docId}/content?${q}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: entry.bytes,
      });
      const more = await this.withLock(entry.docId, async () => {
        this.confirmed.set(entry.docId, doc.contentVersion);
        const newer = await getEntry(entry.docId);
        if (newer && newer.savedAt !== entry.savedAt) {
          await putEntry({ ...newer, baseVersion: doc.contentVersion });
          return true;
        }
        await removeEntryIf(entry.docId, entry.savedAt);
        return false;
      });
      this.set(entry.docId, { status: more ? "pending" : "saved", lastSavedAt: Date.now(), version: doc.contentVersion, message: undefined });
      this.onSaved.forEach((f) => f(entry.docId, doc));
      return true;
    } catch (e) {
      return this.failed(entry, e);
    }
  }

  private async failed(entry: OutboxEntry, e: unknown): Promise<boolean> {
    const err = e instanceof ApiError ? e : new ApiError(0, "network", "Sin conexión con el servidor");
    if (err.status === 409) {
      return this.keepAsCopy(entry, String(err.body.reason ?? "version"));
    }
    if (err.status === 401) {
      this.set(entry.docId, { status: "auth", message: "La sesión venció. Iniciá sesión de nuevo: los cambios siguen guardados en este navegador." });
      return false;
    }
    if (err.retryable) {
      const attempts = entry.attempts + 1;
      await putEntry({ ...entry, attempts, lastError: err.message });
      const delay = Math.min(60_000, 1000 * 2 ** Math.min(attempts, 6)) + Math.random() * 500;
      this.set(entry.docId, {
        status: err.status === 0 ? "offline" : "retrying",
        message: `${err.message}. Reintento automático en ${Math.round(delay / 1000)} s.`,
        nextRetryAt: Date.now() + delay,
      });
      this.timers.set(entry.docId, setTimeout(() => this.kick(entry.docId), delay));
      return false;
    }
    await putEntry({ ...entry, lastError: err.message });
    this.set(entry.docId, { status: "error", message: err.message });
    return false;
  }

  /** A newer version exists: keep this work as a new document, never overwrite. */
  private async keepAsCopy(entry: OutboxEntry, reason: string): Promise<boolean> {
    try {
      const copy = await api<DocumentDTO>(`/api/documents/${entry.docId}/conflict-copy?fileName=${encodeURIComponent(entry.fileName)}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: entry.bytes,
      });
      const moved = await this.withLock(entry.docId, async () => {
        const newer = await getEntry(entry.docId);
        await deleteEntry(entry.docId);
        if (newer && newer.savedAt !== entry.savedAt) {
          // A save that arrived meanwhile belongs to the copy now.
          await putEntry({ ...newer, docId: copy.id, baseVersion: copy.contentVersion, attempts: 0 });
          return true;
        }
        return false;
      });
      this.confirmed.set(copy.id, copy.contentVersion);
      if (moved) this.kick(copy.id);
      this.set(entry.docId, {
        status: "conflict",
        message:
          reason === "remote"
            ? `El archivo se modificó en Google Drive fuera de la app. Tus cambios se guardaron como “${copy.title}”.`
            : `Otra sesión guardó una versión más nueva. Tus cambios se guardaron como “${copy.title}”.`,
      });
      this.set(copy.id, { status: "saved", lastSavedAt: Date.now(), version: copy.contentVersion });
      this.onConflict.forEach((f) => f(entry.docId, copy, reason));
      return true;
    } catch (e) {
      const err = e instanceof ApiError ? e : new ApiError(0, "network", "Sin conexión");
      if (err.retryable) {
        this.set(entry.docId, { status: "retrying", message: "Hay una versión más nueva; se guardará tu trabajo como copia cuando haya conexión." });
        this.timers.set(entry.docId, setTimeout(() => this.kick(entry.docId), 5000));
      } else {
        this.set(entry.docId, { status: "error", message: `No se pudo guardar la copia: ${err.message}` });
      }
      return false;
    }
  }

  /** Gives up on a pending save the user chose to discard (after offering a download). */
  async discard(docId: string) {
    await deleteEntry(docId);
    this.set(docId, { status: "saved", message: undefined });
  }

  forget(docId: string) {
    if (this.states.get(docId)?.status === "conflict") {
      this.states.delete(docId);
      this.snapshot = Object.fromEntries(this.states);
      this.listeners.forEach((l) => l());
    }
  }
}

export const sync = new SyncManager();

/** The server has no sync state; one shared object, so React sees the same snapshot every time. */
const NO_STATES: Record<string, DocSyncState> = Object.freeze({}) as Record<string, DocSyncState>;

export function useSyncStates(): Record<string, DocSyncState> {
  return useSyncExternalStore(sync.subscribe, sync.getSnapshot, () => NO_STATES);
}

export { getEntry as getPendingEntry, listEntries as listPendingEntries };
