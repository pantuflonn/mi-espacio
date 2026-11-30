/// <reference lib="webworker" />
/**
 * Mi espacio's service worker (bundled into public/sw.js by scripts/build-sw.mjs).
 *
 * For someone who keeps their documents on their computer (online mode, «Esta PC»), it answers the
 * library requests of the app's pages (/api/folders…, /api/documents…, /api/recent, /api/search,
 * /api/sync) from the folder they chose, so their documents never reach the server. It also keeps
 * their profile's copies up to date (publisher.ts): before the server is told to show a folder or
 * a document, it sends their copies; after every change it sends new ones and withdraws whatever
 * stops being shown.
 *
 * It does nothing for anyone else: with no account active in this browser (idb.ts), every
 * request goes to the server untouched.
 */
import { ACTIVE_KEY, kvDelete, kvGet, rootKey, type ActiveDevice, type DeviceRoot } from "./idb";
import { PublishError, Publisher } from "./publisher";
import { changesLibrary, errorResponse, handleLibraryRequest, isLibraryPath } from "./routes";
import { DeviceStore, type DirHandleLike } from "./store";

declare const self: ServiceWorkerGlobalScope;

const VERSION = "1";

self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

interface Current {
  userId: string;
  chosenAt: number;
  store: DeviceStore;
  publisher: Publisher;
}

let current: Current | null = null;

async function active(): Promise<Current | null> {
  const who = await kvGet<ActiveDevice>(ACTIVE_KEY).catch(() => undefined);
  if (!who) {
    current = null;
    return null;
  }
  const root = await kvGet<DeviceRoot>(rootKey(who.userId)).catch(() => undefined);
  if (!root?.handle) {
    current = null;
    return null;
  }
  if (current && current.userId === who.userId && current.chosenAt === root.chosenAt) return current;
  const store = new DeviceStore(root.handle as DirHandleLike);
  current = { userId: who.userId, chosenAt: root.chosenAt, store, publisher: new Publisher(store, self.location.origin) };
  return current;
}

self.addEventListener("message", (event) => {
  const data = event.data as { type?: string } | null;
  switch (data?.type) {
    case "claim":
      event.waitUntil(self.clients.claim());
      break;
    case "reset":
      current = null;
      break;
    case "publish":
      // A page opened (or the folder was opened again): bring the profile up to date with what
      // changed in the folder meanwhile, outside the app too.
      event.waitUntil(
        active().then((c) => c?.publisher.schedule(500)),
      );
      break;
    case "version":
      event.source?.postMessage({ type: "version", version: VERSION });
      break;
  }
});

/** Tells the pages the folder can't be used now (permission withdrawn, folder moved or deleted). */
async function tellPages(type: "device-locked" | "device-missing") {
  for (const c of await self.clients.matchAll({ type: "window" })) c.postMessage({ type });
}

function failure(e: unknown): Response {
  const name = e instanceof DOMException ? e.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    void tellPages("device-locked");
    return errorResponse(409, "device_locked", "Tu navegador necesita permiso para abrir tu carpeta de Mi espacio. Volvé a abrirla para seguir.");
  }
  if (name === "NotFoundError") {
    void tellPages("device-missing");
    return errorResponse(409, "device_missing", "No encuentro tu carpeta de Mi espacio: puede que se haya movido o borrado. Volvé a elegirla.");
  }
  if (name === "QuotaExceededError") return errorResponse(507, "device_full", "No queda espacio en el disco para guardar.");
  const message = e instanceof Error ? e.message : String(e);
  return errorResponse(500, "device_error", `No se pudo usar tu carpeta de Mi espacio: ${message}`);
}

/** Sending the profile's copies first, then telling the server what to show. */
async function profileChange(c: Current, req: Request, what: "folders" | "showcase", event: FetchEvent): Promise<Response> {
  const text = await req.text();
  let ids: string[] | null = null;
  try {
    const body = JSON.parse(text) as { ids?: unknown };
    if (Array.isArray(body.ids) && body.ids.every((x) => typeof x === "string")) ids = body.ids as string[];
  } catch {
    /* the server answers the error */
  }
  if (ids) {
    try {
      await c.publisher.sync(what === "folders" ? { folders: ids, withdraw: false } : { showcase: ids, withdraw: false });
    } catch (e) {
      if (e instanceof PublishError) return errorResponse(e.status, e.code, e.message);
      return failure(e);
    }
  }
  const res = await fetch(req.url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: text, credentials: "same-origin" });
  if (res.ok) event.waitUntil(c.publisher.schedule(200));
  return res;
}

async function handle(event: FetchEvent, url: URL): Promise<Response> {
  const req = event.request;
  if (url.pathname === "/api/auth/logout") {
    // Signing out: this browser stops answering for that account until it signs in again.
    await kvDelete(ACTIVE_KEY).catch(() => undefined);
    current = null;
    return fetch(req);
  }
  const c = await active();
  if (!c) return fetch(req);
  if (req.method === "PUT" && url.pathname === "/api/profile/folders") return profileChange(c, req, "folders", event);
  if (req.method === "PUT" && url.pathname === "/api/profile/showcase") return profileChange(c, req, "showcase", event);
  if (!isLibraryPath(url.pathname)) return fetch(req);
  let res: Response;
  try {
    res = await handleLibraryRequest(c.store, req, url);
  } catch (e) {
    return failure(e);
  }
  if (res.ok && changesLibrary(req.method, url.pathname)) event.waitUntil(c.publisher.schedule());
  return res;
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const p = url.pathname;
  const mine = isLibraryPath(p) || p === "/api/profile/folders" || p === "/api/profile/showcase" || p === "/api/auth/logout";
  if (!mine) return;
  event.respondWith(handle(event, url).catch((e) => failure(e)));
});
