"use client";

import { ACTIVE_KEY, kvDelete, kvGet, kvSet, rootKey, type DeviceRoot } from "./idb";

/**
 * The page's side of keeping documents on this computer (online mode, «Esta PC»): choosing the
 * folder, the browser's permission to use it, and the service worker that answers the library's
 * requests from it (sw.ts).
 */

type PermissionMode = { mode: "readwrite" };
interface PickerHandle {
  kind: "directory";
  name: string;
  queryPermission?(d: PermissionMode): Promise<PermissionState>;
  requestPermission?(d: PermissionMode): Promise<PermissionState>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<PickerHandle>;
  values(): AsyncIterable<{ kind: string; name: string }>;
}
type PickerWindow = Window & {
  showDirectoryPicker?: (o?: { id?: string; mode?: "read" | "readwrite"; startIn?: string }) => Promise<PickerHandle>;
};

export interface DeviceSupport {
  /** The browser can open a folder of the computer (Chrome, Edge, Opera; Brave with a setting). */
  folder: boolean;
  /** Its own private folder, when it can't open one (most browsers). */
  browser: boolean;
  /** Service workers (the app needs them to read documents from the folder). */
  worker: boolean;
}

export function deviceSupport(): DeviceSupport {
  if (typeof window === "undefined") return { folder: false, browser: false, worker: false };
  return {
    folder: typeof (window as PickerWindow).showDirectoryPicker === "function",
    browser: typeof navigator.storage?.getDirectory === "function",
    worker: "serviceWorker" in navigator && window.isSecureContext,
  };
}

export const APP_FOLDER = "Mi espacio";

async function hasEntry(dir: PickerHandle, name: string): Promise<boolean> {
  for await (const e of dir.values()) if (e.name === name) return true;
  return false;
}

/**
 * Asks the person for a folder (the system's dialog). The documents go in a «Mi espacio» folder
 * inside it, so choosing «Documentos» doesn't turn everything in it into the app's folders; a
 * folder already called that, or already used by the app, is used as it is.
 */
export async function chooseFolder(userId: string): Promise<DeviceRoot> {
  const picker = (window as PickerWindow).showDirectoryPicker;
  if (!picker) throw new Error("Este navegador no puede abrir carpetas de la PC. Usá Chrome o Edge.");
  const picked = await picker({ id: "mi-espacio", mode: "readwrite", startIn: "documents" });
  // The dialog asked for reading and writing already; ask again only if it wasn't given.
  if ((await picked.queryPermission?.({ mode: "readwrite" })) === "prompt" && (await picked.requestPermission?.({ mode: "readwrite" })) !== "granted") {
    throw new Error("Sin permiso para guardar en esa carpeta");
  }
  const usable = picked.name === APP_FOLDER || (await hasEntry(picked, ".mi-espacio"));
  const handle = usable ? picked : await picked.getDirectoryHandle(APP_FOLDER, { create: true });
  const label = usable ? picked.name : `${picked.name} › ${APP_FOLDER}`;
  const root: DeviceRoot = { kind: "folder", handle, label, chosenAt: Date.now() };
  await kvSet(rootKey(userId), root);
  return root;
}

/** The browser's own private folder (not visible as files on the computer). */
export async function pickBrowserFolder(userId: string): Promise<DeviceRoot> {
  const opfs = await navigator.storage.getDirectory();
  const handle = await opfs.getDirectoryHandle("mi-espacio", { create: true });
  await navigator.storage.persist?.().catch(() => false);
  const root: DeviceRoot = { kind: "browser", handle, label: "este navegador", chosenAt: Date.now() };
  await kvSet(rootKey(userId), root);
  return root;
}

export type RootState =
  | { state: "none" }
  | { state: "needs-permission"; root: DeviceRoot }
  | { state: "missing"; root: DeviceRoot }
  | { state: "ready"; root: DeviceRoot };

/** Whether this browser has the account's folder, and may use it now. */
export async function rootState(userId: string): Promise<RootState> {
  const root = await kvGet<DeviceRoot>(rootKey(userId)).catch(() => undefined);
  if (!root?.handle) return { state: "none" };
  const handle = root.handle as PickerHandle;
  if (root.kind === "folder" && handle.queryPermission) {
    const p = await handle.queryPermission({ mode: "readwrite" }).catch(() => "prompt" as PermissionState);
    if (p !== "granted") return { state: "needs-permission", root };
  }
  try {
    await handle.getDirectoryHandle(".mi-espacio", { create: true });
  } catch (e) {
    if (e instanceof DOMException && e.name === "NotAllowedError") return { state: "needs-permission", root };
    return { state: "missing", root };
  }
  return { state: "ready", root };
}

/** Asks again for the permission to use the folder (must follow a click). */
export async function allowFolder(root: DeviceRoot): Promise<boolean> {
  const handle = root.handle as PickerHandle;
  if (!handle.requestPermission) return true;
  return (await handle.requestPermission({ mode: "readwrite" })) === "granted";
}

export async function forgetFolder(userId: string): Promise<void> {
  await kvDelete(rootKey(userId));
  await tellWorker({ type: "reset" });
}

async function tellWorker(message: unknown): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration("/").catch(() => undefined);
  (navigator.serviceWorker?.controller ?? reg?.active)?.postMessage(message);
}

/**
 * Starts answering this account's library from its folder: the account becomes the active one
 * in this browser and the service worker takes over the page's requests. Resolves once it does.
 */
export async function startDevice(userId: string): Promise<void> {
  await kvSet(ACTIVE_KEY, { userId });
  const sw = navigator.serviceWorker;
  const reg = await sw.register("/sw.js", { scope: "/", updateViaCache: "none" });
  if (!sw.controller) {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("El navegador no activó el modo «Esta PC» (service worker). Recargá la página.")), 15_000);
      const done = () => {
        clearTimeout(timeout);
        resolve();
      };
      sw.addEventListener("controllerchange", done, { once: true });
      // Installed already (after a hard reload, say): ask it to take this page.
      const ask = () => (reg.active ?? reg.waiting ?? reg.installing)?.postMessage({ type: "claim" });
      ask();
      setTimeout(ask, 1000);
      if (sw.controller) done();
    });
  }
  await tellWorker({ type: "reset" });
  await tellWorker({ type: "publish" });
}

/** Someone who doesn't keep documents here uses this browser: nothing is answered from a folder. */
export async function stopDevice(): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  const reg = await navigator.serviceWorker.getRegistration("/").catch(() => undefined);
  if (!reg) return;
  await kvDelete(ACTIVE_KEY).catch(() => undefined);
  await reg.unregister().catch(() => false);
}

/** The worker says the folder can't be used now; `fn` is called with why. */
export function onDeviceTrouble(fn: (why: "locked" | "missing") => void): () => void {
  if (typeof navigator === "undefined" || !navigator.serviceWorker) return () => undefined;
  const listener = (e: MessageEvent) => {
    const t = (e.data as { type?: string } | null)?.type;
    if (t === "device-locked") fn("locked");
    if (t === "device-missing") fn("missing");
  };
  navigator.serviceWorker.addEventListener("message", listener);
  return () => navigator.serviceWorker.removeEventListener("message", listener);
}
