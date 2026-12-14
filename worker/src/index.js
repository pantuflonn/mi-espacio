/**
 * Miiseik · archivos (Cloudflare Worker delante del bucket R2 «miiseik-social»).
 *
 * Guarda lo que cada persona muestra en su perfil para que se vea desde cualquier PC: la foto, el
 * banner y el fondo, y desde la 0.3.2 las copias de los documentos de Favoritos y de las carpetas
 * mostradas, con sus portadas. No tiene secretos: quién es cada uno lo dice el token de Supabase
 * (ES256, verificado con las claves públicas del proyecto) y quién puede ver qué lo decide la misma
 * base, con su Row Level Security (se le pregunta con el token de quien mira).
 *
 *   PUT    /f/<uid>/perfil/<parte>-<sha256>.<ext>           foto, banner o fondo (hasta 5 MB; reemplaza la anterior de esa parte;
 *                                                            el banner y el fondo pueden ser un video mp4 o webm)
 *   PUT    /f/<uid>/docs/<id>-<sha256>.<ext>                copia de un documento mostrado (hasta 20 MB)
 *   PUT    /f/<uid>/portadas/<d|f>-<id>-<sha256>.<ext>      portada de un documento o una carpeta mostrados (hasta 5 MB)
 *   GET    /f/<clave>                                       leer (quien puede ver el perfil y ese archivo está en él; caché de un año)
 *   DELETE /f/<clave>                                       borrar (solo el dueño)
 *   GET    /salud                                           para comprobar que anda
 *
 * Subir y borrar: solo el dueño (el uid de la clave es el del token). El ancho de banda: cada
 * archivo tiene un nombre nuevo por versión (el hash de su contenido) y se sirve con caché
 * inmutable, y la app de cada PC lo guarda en disco, así se baja una vez por PC.
 */

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_DOC_BYTES = 20 * 1024 * 1024;
const TYPES = { webp: "image/webp", jpg: "image/jpeg", png: "image/png", gif: "image/gif", avif: "image/avif", mp4: "video/mp4", webm: "video/webm" };
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IMG = "webp|jpg|png|gif|avif";
// The banner and the background can also be a short video; the photo and the covers can't.
const LOOK_MEDIA = `${IMG}|mp4|webm`;
const DOC_EXTS = "docx|docm|dotx|dotm|doc|dot|odt|ott|fodt|rtf|txt|md|html|htm|tex";
const PERFIL = new RegExp(`^(${UUID})/perfil/(?:(avatar)-([0-9a-f]{16,64})\\.(${IMG})|(banner|background)-([0-9a-f]{16,64})\\.(${LOOK_MEDIA}))$`);
const DOC = new RegExp(`^(${UUID})/docs/([A-Za-z0-9_-]{6,40})-([0-9a-f]{16,64})\\.(${DOC_EXTS})$`);
const PORTADA = new RegExp(`^(${UUID})/portadas/([df])-([A-Za-z0-9_-]{6,40})-([0-9a-f]{16,64})\\.(${IMG})$`);
const CACHE = "private, max-age=31536000, immutable";

/** What a key names: whose it is, which kind of file, its hash and extension. */
export function parseKey(key) {
  let m = PERFIL.exec(key);
  if (m) {
    const part = m[2] ?? m[5];
    const hash = m[3] ?? m[6];
    const ext = m[4] ?? m[7];
    return { owner: m[1], kind: "perfil", hash, ext, replaces: `${m[1]}/perfil/${part}-`, max: MAX_BYTES, type: TYPES[ext] };
  }
  m = DOC.exec(key);
  if (m) return { owner: m[1], kind: "doc", hash: m[3], ext: m[4], replaces: null, max: MAX_DOC_BYTES, type: "application/octet-stream" };
  m = PORTADA.exec(key);
  if (m) return { owner: m[1], kind: "portada", hash: m[4], ext: m[5], replaces: null, max: MAX_BYTES, type: TYPES[m[5]] };
  return null;
}

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });
const problem = (status, message) => json(status, { error: message });

const b64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const text = (bytes) => new TextDecoder().decode(bytes);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

let jwks = null;
let jwksAt = 0;

async function publicKeys(env, fresh = false) {
  if (!jwks || fresh || Date.now() - jwksAt > 60 * 60 * 1000) {
    const res = await fetch(`${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`);
    if (!res.ok) throw new Error(`jwks ${res.status}`);
    jwks = (await res.json()).keys ?? [];
    jwksAt = Date.now();
  }
  return jwks;
}

/** The token's claims if Supabase signed it, it hasn't expired and it is a signed-in person; else null. */
export async function verifyToken(token, env) {
  const parts = (token ?? "").split(".");
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(text(b64u(parts[0])));
    if (header.alg !== "ES256") return null;
    let jwk = (await publicKeys(env)).find((k) => k.kid === header.kid);
    if (!jwk) jwk = (await publicKeys(env, true)).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, b64u(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const claims = JSON.parse(text(b64u(parts[1])));
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) return null;
    if (claims.role !== "authenticated" || typeof claims.sub !== "string") return null;
    return claims;
  } catch {
    return null;
  }
}

function bearer(request) {
  const h = request.headers.get("Authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7) : null;
}

async function ask(env, token, path) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: env.SUPABASE_KEY, Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (res.status === 401) return 401;
  if (!res.ok) return 502;
  return (await res.json()).length > 0 ? 200 : 404;
}

/** Whether the person behind the token sees this file on that profile (the database's own rules decide). */
async function canRead(env, token, k, key) {
  const owner = `owner_id=eq.${k.owner}`;
  const is = encodeURIComponent(key);
  if (k.kind === "perfil") {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?id=eq.${k.owner}&select=avatar_key,banner_key,background_key`, {
      headers: { apikey: env.SUPABASE_KEY, Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (res.status === 401) return 401;
    if (!res.ok) return 502;
    const p = (await res.json())[0];
    return p && [p.avatar_key, p.banner_key, p.background_key].includes(key) ? 200 : 404;
  }
  if (k.kind === "doc") return ask(env, token, `published_docs?${owner}&content_key=eq.${is}&select=id&limit=1`);
  const [docs, folders] = await Promise.all([
    ask(env, token, `published_docs?${owner}&cover_key=eq.${is}&select=id&limit=1`),
    ask(env, token, `published_folders?${owner}&cover_key=eq.${is}&select=id&limit=1`),
  ]);
  if (docs === 200 || folders === 200) return 200;
  return docs === 404 && folders === 404 ? 404 : docs !== 404 ? docs : folders;
}

/** Whether the first bytes are an MP4 («ftyp») or a WebM (EBML header), as the extension says. */
export function looksLikeVideo(head, ext) {
  if (head.length < 12) return false;
  if (ext === "mp4") return String.fromCharCode(head[4], head[5], head[6], head[7]) === "ftyp";
  return head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
}

const tooHeavy = (k) => problem(413, k.kind === "doc" ? "El documento pesa más de 20 MB" : "El archivo pesa más de 5 MB");

async function put(request, env, key, k) {
  const claims = await verifyToken(bearer(request), env);
  if (!claims) return problem(401, "Sesión inválida o vencida");
  if (claims.sub !== k.owner) return problem(403, "Solo el dueño sube sus archivos");
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim();
  if (k.kind !== "doc" && type !== k.type) return problem(415, "Tipo de archivo no permitido");
  if (Number(request.headers.get("Content-Length") ?? 0) > k.max) return tooHeavy(k);
  const body = await request.arrayBuffer();
  if (body.byteLength === 0) return problem(400, k.kind === "doc" ? "El documento está vacío" : "La imagen está vacía");
  if (body.byteLength > k.max) return tooHeavy(k);
  if (!hex(await crypto.subtle.digest("SHA-256", body)).startsWith(k.hash)) return problem(400, "El nombre no coincide con el contenido");
  if ((k.ext === "mp4" || k.ext === "webm") && !looksLikeVideo(new Uint8Array(body, 0, Math.min(12, body.byteLength)), k.ext)) return problem(415, "El archivo no es un video MP4 o WebM");
  await env.ARCHIVOS.put(key, body, { httpMetadata: { contentType: k.type, cacheControl: CACHE } });
  // One file per part of the profile: the earlier versions go. (Documents and covers: the app
  // deletes the earlier one once the profile points at the new one.)
  if (k.replaces) {
    const earlier = await env.ARCHIVOS.list({ prefix: k.replaces });
    for (const o of earlier.objects) if (o.key !== key) await env.ARCHIVOS.delete(o.key);
  }
  return json(201, { key, size: body.byteLength });
}

async function get(request, env, key, k) {
  const token = bearer(request);
  if (!token) return problem(401, "Falta la sesión");
  const allowed = await canRead(env, token, k, key);
  if (allowed !== 200) return problem(allowed, allowed === 404 ? "No disponible" : allowed === 401 ? "Sesión inválida o vencida" : "La base no respondió");
  const object = await env.ARCHIVOS.get(key);
  if (!object) return problem(404, "No disponible");
  const headers = {
    "Content-Type": object.httpMetadata?.contentType ?? k.type,
    "Content-Length": String(object.size),
    "Cache-Control": CACHE,
    ETag: object.httpEtag,
    "X-Content-Type-Options": "nosniff",
  };
  if (k.kind === "doc") headers["Content-Disposition"] = "attachment";
  return new Response(object.body, { headers });
}

async function remove(request, env, key, k) {
  const claims = await verifyToken(bearer(request), env);
  if (!claims) return problem(401, "Sesión inválida o vencida");
  if (claims.sub !== k.owner) return problem(403, "Solo el dueño borra sus archivos");
  await env.ARCHIVOS.delete(key);
  return new Response(null, { status: 204 });
}

/**
 * Despertador: Supabase pausa los proyectos gratis con poca actividad en una semana. Cada 6 horas
 * (cron en wrangler.toml) llama a public.despertar(), que guarda la hora en una fila. Devuelve
 * lo que pasó para el registro del Worker; nunca tira error.
 */
export async function despertar(env) {
  try {
    const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/despertar`, {
      method: "POST",
      headers: { apikey: env.SUPABASE_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
    });
    const texto = (await res.text()).slice(0, 200);
    return { ok: res.ok, status: res.status, respuesta: texto };
  } catch (e) {
    return { ok: false, status: 0, respuesta: String(e).slice(0, 200) };
  }
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(
      despertar(env).then((r) => (r.ok ? console.log("[despertador]", r.respuesta) : console.error("[despertador] falló", JSON.stringify(r)))),
    );
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/salud") return json(200, { ok: true });
    if (!url.pathname.startsWith("/f/")) return problem(404, "No existe");
    const key = decodeURIComponent(url.pathname.slice(3));
    const k = parseKey(key);
    if (!k) return problem(404, "No existe");
    try {
      if (request.method === "PUT") return await put(request, env, key, k);
      if (request.method === "GET") return await get(request, env, key, k);
      if (request.method === "DELETE") return await remove(request, env, key, k);
      return problem(405, "Método no permitido");
    } catch (e) {
      console.error(e);
      return problem(500, "Error interno");
    }
  },
};
