/**
 * Miiseik · archivos (Cloudflare Worker delante del bucket R2 «miiseik-social»).
 *
 * Guarda lo que cada persona muestra en su perfil (por ahora: foto, banner y fondo) para que se vea
 * desde cualquier PC. No tiene secretos: quién es cada uno lo dice el token de Supabase (ES256,
 * verificado con las claves públicas del proyecto) y quién puede ver qué lo decide la misma base,
 * con su Row Level Security (se le pregunta con el token de quien mira).
 *
 *   PUT    /f/<uid>/perfil/<parte>-<sha256>.<ext>   subir (solo el dueño; hasta 5 MB; reemplaza la anterior de esa parte)
 *   GET    /f/<uid>/perfil/<archivo>                leer (quien puede ver el perfil; caché de un año)
 *   DELETE /f/<uid>/perfil/<archivo>                borrar (solo el dueño)
 *   GET    /salud                                   para comprobar que anda
 *
 * El ancho de banda: cada archivo tiene un nombre nuevo por versión y se sirve con caché inmutable,
 * y la app de cada PC lo guarda en disco, así cada imagen se baja una vez por PC.
 */

export const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = { webp: "image/webp", jpg: "image/jpeg", png: "image/png", gif: "image/gif", avif: "image/avif" };
const KEY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/perfil\/(avatar|banner|background)-([0-9a-f]{16,64})\.(webp|jpg|png|gif|avif)$/;
const CACHE = "private, max-age=31536000, immutable";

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

/** Whether the person behind the token sees this file on that profile (the database's own rules decide). */
async function canRead(env, token, owner, key) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?id=eq.${owner}&select=avatar_key,banner_key,background_key`, {
    headers: { apikey: env.SUPABASE_KEY, Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (res.status === 401) return 401;
  if (!res.ok) return 502;
  const rows = await res.json();
  const p = rows[0];
  return p && [p.avatar_key, p.banner_key, p.background_key].includes(key) ? 200 : 404;
}

async function put(request, env, key, m) {
  const claims = await verifyToken(bearer(request), env);
  if (!claims) return problem(401, "Sesión inválida o vencida");
  if (claims.sub !== m[1]) return problem(403, "Solo el dueño sube sus archivos");
  const type = (request.headers.get("Content-Type") ?? "").split(";")[0].trim();
  if (type !== TYPES[m[4]]) return problem(415, "Tipo de imagen no permitido");
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_BYTES) return problem(413, "La imagen pesa más de 5 MB");
  const body = await request.arrayBuffer();
  if (body.byteLength === 0) return problem(400, "La imagen está vacía");
  if (body.byteLength > MAX_BYTES) return problem(413, "La imagen pesa más de 5 MB");
  if (!hex(await crypto.subtle.digest("SHA-256", body)).startsWith(m[3])) return problem(400, "El nombre no coincide con el contenido");
  await env.ARCHIVOS.put(key, body, { httpMetadata: { contentType: type, cacheControl: CACHE } });
  // One file per part: the earlier versions go.
  const earlier = await env.ARCHIVOS.list({ prefix: `${m[1]}/perfil/${m[2]}-` });
  for (const o of earlier.objects) if (o.key !== key) await env.ARCHIVOS.delete(o.key);
  return json(201, { key, size: body.byteLength });
}

async function get(request, env, key, m) {
  const token = bearer(request);
  if (!token) return problem(401, "Falta la sesión");
  const allowed = await canRead(env, token, m[1], key);
  if (allowed !== 200) return problem(allowed, allowed === 404 ? "No disponible" : allowed === 401 ? "Sesión inválida o vencida" : "La base no respondió");
  const object = await env.ARCHIVOS.get(key);
  if (!object) return problem(404, "No disponible");
  return new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? TYPES[m[4]],
      "Content-Length": String(object.size),
      "Cache-Control": CACHE,
      ETag: object.httpEtag,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

async function remove(request, env, key, m) {
  const claims = await verifyToken(bearer(request), env);
  if (!claims) return problem(401, "Sesión inválida o vencida");
  if (claims.sub !== m[1]) return problem(403, "Solo el dueño borra sus archivos");
  await env.ARCHIVOS.delete(key);
  return new Response(null, { status: 204 });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/salud") return json(200, { ok: true });
    if (!url.pathname.startsWith("/f/")) return problem(404, "No existe");
    const key = decodeURIComponent(url.pathname.slice(3));
    const m = KEY.exec(key);
    if (!m) return problem(404, "No existe");
    try {
      if (request.method === "PUT") return await put(request, env, key, m);
      if (request.method === "GET") return await get(request, env, key, m);
      if (request.method === "DELETE") return await remove(request, env, key, m);
      return problem(405, "Método no permitido");
    } catch (e) {
      console.error(e);
      return problem(500, "Error interno");
    }
  },
};
