/**
 * A tiny key-value store in IndexedDB, shared by the page and the service worker (both run in this
 * browser, on this origin). It keeps which account is using this browser and the handle of the
 * folder of each account's documents: handles to files and folders can be stored in IndexedDB,
 * and the service worker reads them from there.
 */

const DB = "mi-espacio-dispositivo";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export function kvGet<T>(key: string): Promise<T | undefined> {
  return run("readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
}

export function kvSet(key: string, value: unknown): Promise<IDBValidKey> {
  return run("readwrite", (s) => s.put(value, key));
}

export function kvDelete(key: string): Promise<undefined> {
  return run("readwrite", (s) => s.delete(key) as IDBRequest<undefined>);
}

/** Who uses this browser now (the account signed in on its pages), for the service worker. */
export interface ActiveDevice {
  userId: string;
}

/** The folder of an account's documents in this browser: one the person chose, or the browser's own. */
export interface DeviceRoot {
  kind: "folder" | "browser";
  /** A FileSystemDirectoryHandle (stored as is). */
  handle: unknown;
  /** The folder's name, to show it. */
  label: string;
  chosenAt: number;
}

export const ACTIVE_KEY = "active";
export const rootKey = (userId: string) => `root:${userId}`;
