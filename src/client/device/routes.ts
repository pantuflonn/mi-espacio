import { DeviceError, type Bytes, type DeviceStore } from "./store";

/**
 * The app's library requests (/api/folders…, /api/documents…, /api/recent, /api/search,
 * /api/sync), answered from the person's own folder instead of the server: same paths, same
 * answers. The service worker (sw.ts) sends them here for someone who keeps their documents on
 * their computer.
 */

/** The requests this answers; everything else goes to the server as always. */
export function isLibraryPath(pathname: string): boolean {
  return (
    pathname === "/api/folders" ||
    pathname.startsWith("/api/folders/") ||
    pathname === "/api/documents" ||
    pathname.startsWith("/api/documents/") ||
    pathname === "/api/recent" ||
    pathname === "/api/search" ||
    pathname === "/api/sync"
  );
}

/** What changes the library (so the profile's copies may need updating afterwards). */
export function changesLibrary(method: string, pathname: string): boolean {
  if (method === "GET" || method === "HEAD") return false;
  if (/\/editing$/.test(pathname)) return false;
  return true;
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers } });
}

export function errorResponse(status: number, error: string, message: string, extra: Record<string, unknown> = {}): Response {
  return jsonResponse({ error, message, ...extra }, status);
}

function contentDisposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function fileResponse(bytes: Bytes, headers: Record<string, string>): Response {
  return new Response(bytes, { headers: { "Content-Length": String(bytes.length), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers } });
}

async function readJson<T>(req: Request): Promise<T> {
  try {
    const text = await req.text();
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new DeviceError(400, "bad_request", "El cuerpo de la solicitud no es JSON válido");
  }
}

async function readBytes(req: Request, max = 100 * 1024 * 1024): Promise<Bytes> {
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (bytes.length > max) throw new DeviceError(413, "too_large", `El archivo supera los ${Math.round(max / 1048576)} MB`);
  return bytes;
}

function editingSession(body: { session?: unknown }): string {
  if (typeof body.session !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(body.session)) throw new DeviceError(400, "bad_request", "Sesión de edición inválida");
  return body.session;
}

const notHere = (what: string) =>
  new DeviceError(409, "device_storage", `${what} todavía no está disponible para documentos guardados en tu PC. Descargalo y adjuntalo, o elegí Google Drive en Ajustes.`);

const methodNotAllowed = () => new DeviceError(405, "method_not_allowed", "Método no admitido");

/**
 * Answers one library request from `store`. Errors come back as the server's do:
 * `{ error, message, … }` with the same status codes.
 */
export async function handleLibraryRequest(store: DeviceStore, req: Request, url: URL): Promise<Response> {
  try {
    return await route(store, req, url);
  } catch (e) {
    if (e instanceof DeviceError) return errorResponse(e.status, e.code, e.message, e.extra);
    throw e;
  }
}

async function route(store: DeviceStore, req: Request, url: URL): Promise<Response> {
  const method = req.method.toUpperCase();
  const q = url.searchParams;
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent); // ["api", "folders", id, …]
  const [, area, id, sub, subId, subSub] = parts;

  if (area === "recent" && parts.length === 2) {
    if (method !== "GET") throw methodNotAllowed();
    const limit = Math.min(50, Math.max(1, Number(q.get("limit") ?? 12) || 12));
    return jsonResponse(await store.recent(limit));
  }
  if (area === "search" && parts.length === 2) {
    if (method !== "GET") throw methodNotAllowed();
    return jsonResponse(await store.search(q.get("q") ?? "", q.get("content") === "1"));
  }
  if (area === "sync" && parts.length === 2) {
    if (method !== "POST") throw methodNotAllowed();
    return jsonResponse(await store.rescan());
  }

  if (area === "folders") {
    if (!id) {
      if (method === "GET") return jsonResponse(await store.listFolders(q.get("sort")));
      if (method === "POST") {
        const body = await readJson<{ name?: unknown }>(req);
        return jsonResponse(await store.createFolder(body.name), 201);
      }
      throw methodNotAllowed();
    }
    if (id === "reorder" && !sub) {
      if (method !== "POST") throw methodNotAllowed();
      return jsonResponse(await store.reorderFolders((await readJson<{ ids?: unknown }>(req)).ids));
    }
    if (!sub) {
      if (method === "GET") return jsonResponse(await store.getFolder(id));
      if (method === "PATCH") return jsonResponse(await store.renameFolder(id, (await readJson<{ name?: unknown }>(req)).name));
      if (method === "DELETE") {
        await store.deleteFolder(id);
        return jsonResponse({ ok: true });
      }
      throw methodNotAllowed();
    }
    if (sub === "cover" && !subId) return coverRoute(store, "folder", id, req, method);
    if (sub === "documents" && !subId) {
      if (method === "GET") return jsonResponse(await store.listDocuments(id, q.get("sort")));
      if (method === "POST") {
        const body = await readJson<{ title?: unknown; kind?: unknown }>(req);
        return jsonResponse(await store.createBlankDocument(id, body.title, body.kind), 201);
      }
      throw methodNotAllowed();
    }
    if (sub === "documents" && subId === "reorder" && !subSub) {
      if (method !== "POST") throw methodNotAllowed();
      return jsonResponse(await store.reorderDocuments(id, (await readJson<{ ids?: unknown }>(req)).ids));
    }
    if (sub === "upload" && !subId) {
      if (method !== "POST") throw methodNotAllowed();
      const rawName = req.headers.get("x-file-name");
      if (!rawName) throw new DeviceError(400, "bad_request", "Falta el nombre del archivo");
      return jsonResponse(await store.uploadDocument(id, decodeURIComponent(rawName), await readBytes(req)), 201);
    }
    throw new DeviceError(404, "not_found", "No existe");
  }

  if (area === "documents") {
    if (!id) {
      if (method === "GET") return jsonResponse(await store.allDocuments());
      throw methodNotAllowed();
    }
    if (!sub) {
      if (method === "GET") return jsonResponse(await store.getDocument(id));
      if (method === "PATCH") {
        const body = await readJson<{ title?: unknown; folderId?: unknown }>(req);
        let doc = await store.getDocument(id);
        if (body.title !== undefined) doc = await store.renameDocument(id, body.title);
        if (body.folderId !== undefined) doc = await store.moveDocument(id, body.folderId);
        return jsonResponse(doc);
      }
      if (method === "DELETE") return jsonResponse(await store.deleteDocument(id));
      throw methodNotAllowed();
    }
    switch (sub) {
      case "content": {
        if (subId) break;
        if (method === "GET") {
          const { doc, bytes, mime } = await store.readContent(id);
          return fileResponse(bytes, {
            "Content-Type": mime,
            "Content-Disposition": contentDisposition(q.get("download") === "1" ? "attachment" : "inline", doc.fileName),
            "X-Content-Version": String(doc.contentVersion),
          });
        }
        if (method === "PUT") {
          const baseVersion = Number(q.get("baseVersion"));
          if (!Number.isInteger(baseVersion) || baseVersion < 1) throw new DeviceError(400, "bad_request", "Falta baseVersion");
          const bytes = await readBytes(req);
          return jsonResponse(await store.saveContent(id, bytes, { baseVersion, fileName: q.get("fileName") ?? undefined, session: q.get("session") ?? undefined }));
        }
        throw methodNotAllowed();
      }
      case "conflict-copy": {
        if (subId) break;
        if (method !== "POST") throw methodNotAllowed();
        return jsonResponse(await store.conflictCopy(id, await readBytes(req), q.get("fileName") ?? undefined), 201);
      }
      case "export": {
        if (subId) break;
        if (method !== "POST") throw methodNotAllowed();
        const fileName = q.get("fileName");
        if (!fileName) throw new DeviceError(400, "bad_request", "Falta el nombre del archivo");
        return jsonResponse(await store.storeExport(id, fileName, await readBytes(req)), 201);
      }
      case "revisions": {
        if (!subId) {
          if (method !== "GET") throw methodNotAllowed();
          return jsonResponse({ revisions: await store.listRevisions(id) });
        }
        if (subSub) break;
        if (method === "GET") {
          const { doc, bytes, mime } = await store.revisionContent(id, subId);
          return fileResponse(bytes, { "Content-Type": mime, "Content-Disposition": contentDisposition("attachment", `${doc.title} (versión anterior).${doc.ext}`) });
        }
        if (method === "POST") return jsonResponse(await store.restoreRevision(id, subId));
        throw methodNotAllowed();
      }
      case "editing": {
        if (subId) break;
        const body = await readJson<{ session?: unknown }>(req);
        editingSession(body);
        if (method === "POST") return jsonResponse(await store.markOpened(id));
        if (method === "PUT") return jsonResponse(await store.heartbeat(id));
        if (method === "DELETE") return jsonResponse({ ok: true });
        throw methodNotAllowed();
      }
      case "cover":
        if (subId) break;
        return coverRoute(store, "document", id, req, method);
      case "email":
        throw notHere("Enviar por correo");
      case "drive-copy":
        throw notHere("Copiar a Google Drive");
      case "storage":
        throw notHere("Elegir dónde se guarda un documento");
    }
    throw new DeviceError(404, "not_found", "No existe");
  }

  throw new DeviceError(404, "not_found", "No existe");
}

async function coverRoute(store: DeviceStore, kind: "folder" | "document", id: string, req: Request, method: string): Promise<Response> {
  if (method === "GET") {
    const cover = await store.coverContent(kind, id);
    if (req.headers.get("if-none-match") === cover.etag) return new Response(null, { status: 304, headers: { ETag: cover.etag } });
    return new Response(cover.bytes, { headers: { "Content-Type": cover.mime, ETag: cover.etag, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  }
  if (method === "PUT") {
    const bytes = await readBytes(req, 8 * 1024 * 1024);
    return jsonResponse(await store.setCover(kind, id, bytes, (req.headers.get("content-type") ?? "").split(";")[0].trim()));
  }
  if (method === "DELETE") return jsonResponse(await store.removeCover(kind, id));
  throw methodNotAllowed();
}
