"use client";

/**
 * The outbox: every file the editor saves is written here (IndexedDB) before it is uploaded, so a
 * closed tab, a crash or a lost connection never loses it. An entry is removed only once Drive
 * has the content. One entry per document: a newer save replaces an older one not yet uploaded.
 */

export interface OutboxEntry {
  docId: string;
  fileName: string;
  bytes: ArrayBuffer;
  /** The version this content was based on; sent as `baseVersion` for conflict detection. */
  baseVersion: number;
  editorSession: string;
  savedAt: number;
  attempts: number;
  lastError?: string;
}

const DB_NAME = "mi-espacio";
const STORE = "outbox";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: "docId" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB no disponible"));
  });
}

let dbPromise: Promise<IDBDatabase> | null = null;
function database() {
  dbPromise ??= open();
  return dbPromise;
}

async function tx<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    let result: T | undefined;
    if (req) req.onsuccess = () => (result = req.result);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error ?? new Error("Error de IndexedDB"));
    t.onabort = () => reject(t.error ?? new Error("Transacción abortada (¿sin espacio?)"));
  });
}

export function putEntry(entry: OutboxEntry) {
  return tx("readwrite", (s) => s.put(entry));
}

export function getEntry(docId: string) {
  return tx<OutboxEntry>("readonly", (s) => s.get(docId));
}

export async function listEntries(): Promise<OutboxEntry[]> {
  return ((await tx<OutboxEntry[]>("readonly", (s) => s.getAll())) ?? []).sort((a, b) => a.savedAt - b.savedAt);
}

/** Removes the entry only if it is still the one uploaded (not replaced by a newer save meanwhile). */
export async function removeEntryIf(docId: string, savedAt: number) {
  const db = await database();
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction(STORE, "readwrite");
    const s = t.objectStore(STORE);
    const g = s.get(docId);
    g.onsuccess = () => {
      const e = g.result as OutboxEntry | undefined;
      if (e && e.savedAt === savedAt) s.delete(docId);
    };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export function deleteEntry(docId: string) {
  return tx("readwrite", (s) => s.delete(docId));
}
