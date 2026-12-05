import { NextResponse, type NextRequest } from "next/server";
import { config, configProblems, loginMode } from "./config";
import { GUEST_MESSAGE, SIGN_IN_MESSAGE, guestBlocked, mustSignIn, openBeforeSignIn } from "./cloud/gate";
import { openWhileLocked, pinLocked } from "./pin";
import { SESSION_COOKIE, localUser, userForSession, type User } from "./session";
import { storageWhere } from "./storage-choice";

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new HttpError(400, "bad_request", message);
export const notFound = (message = "No encontrado") => new HttpError(404, "not_found", message);

/**
 * A file's bytes as a response, answering `Range: bytes=…` (a video needs it to loop and to seek).
 * Without a range: the whole file (200). With one: that part (206), or 416 if it is outside the file.
 */
export function bytesResponse(req: NextRequest, bytes: Buffer, headers: Record<string, string>): Response {
  const base = { ...headers, "Accept-Ranges": "bytes" };
  const asked = /^bytes=(\d*)-(\d*)$/.exec((req.headers.get("range") ?? "").trim());
  if (!asked || (asked[1] === "" && asked[2] === "")) {
    return new Response(new Uint8Array(bytes), { headers: { ...base, "Content-Length": String(bytes.length) } });
  }
  const size = bytes.length;
  let start: number;
  let end: number;
  if (asked[1] === "") {
    // «bytes=-500»: the last 500 bytes.
    start = Math.max(0, size - Number(asked[2]));
    end = size - 1;
  } else {
    start = Number(asked[1]);
    end = asked[2] === "" ? size - 1 : Math.min(Number(asked[2]), size - 1);
  }
  if (!(start <= end) || start >= size) return new Response(null, { status: 416, headers: { ...base, "Content-Range": `bytes */${size}` } });
  const part = bytes.subarray(start, end + 1);
  return new Response(new Uint8Array(part), { status: 206, headers: { ...base, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(part.length) } });
}

export function json(data: unknown, init?: ResponseInit) {
  return NextResponse.json(data, { ...init, headers: { "Cache-Control": "no-store", ...(init?.headers ?? {}) } });
}

/**
 * Mutating requests must come from this app's own pages: the Origin header (or, when a browser
 * omits it, Sec-Fetch-Site) must match. Together with SameSite cookies this blocks CSRF.
 */
export function checkSameOrigin(req: NextRequest) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  if (origin) {
    if (origin !== config.appOrigin && origin !== req.nextUrl.origin) throw new HttpError(403, "bad_origin", "Origen no permitido");
    return;
  }
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new HttpError(403, "bad_origin", "Origen no permitido");
}

export function currentUser(req: NextRequest): User | null {
  if (configProblems().length > 0) return null;
  if (loginMode() === "none") return localUser();
  return userForSession(req.cookies.get(SESSION_COOKIE)?.value);
}

export function requireUser(req: NextRequest): User {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, "unauthenticated", "Iniciá sesión para continuar");
  // The desktop app is used with a Google account: until the person enters, only the entrance works.
  if (mustSignIn(user.id) && !openBeforeSignIn(req.nextUrl.pathname)) throw new HttpError(401, "signin_required", SIGN_IN_MESSAGE);
  // Modo local: everything but the social side.
  if (guestBlocked(user.id, req.nextUrl.pathname)) throw new HttpError(403, "guest_mode", GUEST_MESSAGE);
  // Ajustes › Seguridad › PIN: until it is typed after the app opened, only the lock screen works.
  if (pinLocked(user.id) && !openWhileLocked(req.nextUrl.pathname)) throw new HttpError(423, "pin_locked", "Escribí tu PIN para entrar");
  return user;
}

/**
 * The signed-in user, for the routes of the library kept by the server (folders, documents,
 * covers, search). Online, someone who keeps their documents on their own computer has no library
 * here: their browser answers those routes itself (src/client/device), so a request that reaches
 * the server means that folder isn't open in this browser.
 */
export function workspaceUser(req: NextRequest): User {
  const user = requireUser(req);
  if (config.storageMode === "online") {
    const where = storageWhere(user.id);
    if (where === null) throw new HttpError(409, "storage_unset", "Primero elegí dónde guardar tus documentos");
    if (where === "device") throw new HttpError(409, "device_storage", "Tus documentos están en tu PC: abrí tu carpeta de Mi espacio en este navegador para verlos");
  }
  return user;
}

type Handler<C> = (req: NextRequest, ctx: C) => Promise<Response> | Response;

/** Wraps a route handler: same-origin check, JSON errors, no stack traces to the client. */
export function route<C>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      checkSameOrigin(req);
      return await handler(req, ctx);
    } catch (e) {
      if (e instanceof HttpError) {
        return json({ error: e.code, message: e.message, ...(e.extra ?? {}) }, { status: e.status });
      }
      console.error("[api]", req.method, req.nextUrl.pathname, e);
      return json({ error: "internal", message: "Error interno del servidor" }, { status: 500 });
    }
  };
}

export async function readJson<T>(req: NextRequest): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    throw badRequest("JSON inválido");
  }
}

/** Reads a request body as bytes, refusing anything over `limit`. */
export async function readBytes(req: NextRequest, limit = config.maxUploadBytes): Promise<Buffer> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > limit) throw new HttpError(413, "too_large", `El archivo supera el límite de ${Math.round(limit / 1048576)} MB`);
  const buf = Buffer.from(await req.arrayBuffer());
  if (buf.length > limit) throw new HttpError(413, "too_large", `El archivo supera el límite de ${Math.round(limit / 1048576)} MB`);
  return buf;
}

export type IdParams = { params: Promise<{ id: string }> };
