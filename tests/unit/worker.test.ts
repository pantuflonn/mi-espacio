/**
 * The files Worker (worker/src/index.js) with a simulated R2 bucket and Supabase: only the owner
 * uploads (token signed with ES256 and checked against the project's public keys), up to 5 MB, one
 * file per part; reading asks the database whether the viewer sees that profile.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker, { MAX_BYTES, MAX_DOC_BYTES, despertar } from "../../worker/src/index.js";

const SUPABASE = "https://nube.test";
const ANA = "11111111-1111-4111-8111-111111111111";
const BRUNO = "22222222-2222-4222-8222-222222222222";

// The project's signing key (Supabase's, simulated) and another one that isn't the project's.
const newPair = () => crypto.webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
const keysReady = (async () => {
  const pair = await newPair();
  const jwk = { ...(await crypto.webcrypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "ES256", use: "sig", key_ops: ["verify"] };
  return { pair, jwk, other: await newPair() };
})();

const b64u = (b: Buffer | Uint8Array | string) => Buffer.from(b).toString("base64url");
async function token(sub: string, opts: { exp?: number; foreign?: boolean; role?: string } = {}) {
  const { pair, other } = await keysReady;
  const head = b64u(JSON.stringify({ alg: "ES256", kid: "k1", typ: "JWT" }));
  const body = b64u(JSON.stringify({ sub, role: opts.role ?? "authenticated", exp: opts.exp ?? Math.floor(Date.now() / 1000) + 3600 }));
  const sig = await crypto.webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, (opts.foreign ? other : pair).privateKey, Buffer.from(`${head}.${body}`));
  return `${head}.${body}.${b64u(new Uint8Array(sig))}`;
}

// Who sees whose profile, and which files it shows (as the database answers).
const profiles = new Map<string, { avatar_key: string | null; banner_key: string | null; background_key: string | null }>();
const blockedFor = new Set<string>(); // "viewer>owner"
// What each one publishes (Favoritos and shown folders): their copies and covers.
const published = {
  docs: [] as { owner: string; content_key?: string; cover_key?: string }[],
  folders: [] as { owner: string; content_key?: string; cover_key?: string }[],
};
const tokens = new Map<string, string>();
globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  if (url.href === `${SUPABASE}/auth/v1/.well-known/jwks.json`) return Response.json({ keys: [(await keysReady).jwk] });
  if (url.pathname === "/rest/v1/profiles") {
    const viewer = tokens.get((new Headers(init.headers).get("authorization") ?? "").slice(7));
    if (!viewer) return Response.json({ code: "PGRST301" }, { status: 401 });
    const owner = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
    const p = profiles.get(owner);
    return Response.json(p && !blockedFor.has(`${viewer}>${owner}`) ? [p] : []);
  }
  if (url.pathname === "/rest/v1/published_docs" || url.pathname === "/rest/v1/published_folders") {
    const viewer = tokens.get((new Headers(init.headers).get("authorization") ?? "").slice(7));
    if (!viewer) return Response.json({ code: "PGRST301" }, { status: 401 });
    const owner = (url.searchParams.get("owner_id") ?? "").replace(/^eq\./, "");
    if (blockedFor.has(`${viewer}>${owner}`)) return Response.json([]);
    const rows = url.pathname.endsWith("docs") ? published.docs : published.folders;
    const col = url.searchParams.has("content_key") ? "content_key" : "cover_key";
    const key = (url.searchParams.get(col) ?? "").replace(/^eq\./, "");
    return Response.json(rows.filter((r) => r.owner === owner && r[col] === key).map(() => ({ id: "x" })));
  }
  if (url.pathname === "/rest/v1/rpc/despertar") {
    despertares.push({ method: init.method ?? "GET", apikey: new Headers(init.headers).get("apikey") ?? "" });
    if (nubeDormida) return Response.json({ message: "proyecto pausado" }, { status: 503 });
    return Response.json("2026-12-14T15:00:00+00:00");
  }
  return new Response("no simulado", { status: 404 });
}) as typeof fetch;
// Lo que recibe el despertador (cada llamado) y si la nube contesta.
const despertares: { method: string; apikey: string }[] = [];
let nubeDormida = false;

const store = new Map<string, { bytes: Uint8Array; type: string }>();
const ARCHIVOS = {
  async put(key: string, body: ArrayBuffer, o: { httpMetadata: { contentType: string } }) {
    store.set(key, { bytes: new Uint8Array(body), type: o.httpMetadata.contentType });
  },
  async get(key: string) {
    const f = store.get(key);
    return f ? { body: f.bytes, size: f.bytes.length, httpMetadata: { contentType: f.type }, httpEtag: '"e"' } : null;
  },
  async list({ prefix }: { prefix: string }) {
    return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) };
  },
  async delete(key: string) {
    store.delete(key);
  },
};
const env = { SUPABASE_URL: SUPABASE, SUPABASE_KEY: "sb_publishable_prueba", ARCHIVOS };

const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex").slice(0, 32);
const call = (method: string, key: string, tok?: string, body?: Uint8Array, type = "image/webp") =>
  worker.fetch(
    new Request(`https://archivos.test/f/${key}`, {
      method,
      headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body ? { "Content-Type": type } : {}) },
      body: body ? new Blob([body as Uint8Array<ArrayBuffer>]) : undefined,
    }),
    env,
  );

test("only the owner uploads; each part keeps one file; the name must match the content", async () => {
  const ana = await token(ANA);
  const v1 = new Uint8Array([1, 2, 3]);
  const k1 = `${ANA}/perfil/banner-${sha(v1)}.webp`;
  assert.equal((await call("PUT", k1, ana, v1)).status, 201);
  assert.equal((await call("PUT", k1, await token(BRUNO), v1)).status, 403, "someone else");
  assert.equal((await call("PUT", k1, undefined, v1)).status, 401, "no session");
  assert.equal((await call("PUT", k1, await token(ANA, { foreign: true }), v1)).status, 401, "not signed by Supabase");
  assert.equal((await call("PUT", k1, await token(ANA, { exp: 1 }), v1)).status, 401, "expired");
  assert.equal((await call("PUT", k1, await token(ANA, { role: "anon" }), v1)).status, 401, "not a person");
  assert.equal((await call("PUT", `${ANA}/perfil/banner-${"0".repeat(32)}.webp`, ana, v1)).status, 400, "name and content differ");
  assert.equal((await call("PUT", k1, ana, v1, "image/png")).status, 415, "type and name differ");
  const v2 = new Uint8Array([4, 5, 6]);
  const k2 = `${ANA}/perfil/banner-${sha(v2)}.webp`;
  assert.equal((await call("PUT", k2, ana, v2)).status, 201);
  assert.deepEqual([...store.keys()], [k2], "the earlier banner is gone");
  assert.equal((await call("PUT", `${ANA}/otra/cosa.webp`, ana, v2)).status, 404, "only the profile's files");
});

test("over 5 MB is refused", async () => {
  const big = new Uint8Array(MAX_BYTES + 1);
  assert.equal((await call("PUT", `${ANA}/perfil/background-${sha(big)}.gif`, await token(ANA), big, "image/gif")).status, 413);
  const ok = new Uint8Array(MAX_BYTES);
  assert.equal((await call("PUT", `${ANA}/perfil/background-${sha(ok)}.gif`, await token(ANA), ok, "image/gif")).status, 201, "exactly 5 MB is fine");
});

test("reading: whoever sees the profile, only the files it shows, cached for a year", async () => {
  const v = new Uint8Array([7, 8, 9]);
  const key = `${ANA}/perfil/avatar-${sha(v)}.png`;
  await call("PUT", key, await token(ANA), v, "image/png");
  const bruno = await token(BRUNO);
  tokens.set(bruno, BRUNO);
  profiles.set(ANA, { avatar_key: null, banner_key: null, background_key: null });
  assert.equal((await call("GET", key, bruno)).status, 404, "not shown on the profile");
  profiles.set(ANA, { avatar_key: key, banner_key: null, background_key: null });
  const res = await call("GET", key, bruno);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.match(res.headers.get("cache-control") ?? "", /immutable/);
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), v);
  assert.equal((await call("GET", key)).status, 401, "without a session");
  blockedFor.add(`${BRUNO}>${ANA}`);
  assert.equal((await call("GET", key, bruno)).status, 404, "across a block the profile isn't there");
});

test("only the owner deletes", async () => {
  const v = new Uint8Array([10]);
  const key = `${ANA}/perfil/avatar-${sha(v)}.webp`;
  await call("PUT", key, await token(ANA), v);
  assert.equal((await call("DELETE", key, await token(BRUNO))).status, 403);
  assert.ok(store.has(key));
  assert.equal((await call("DELETE", key, await token(ANA))).status, 204);
  assert.ok(!store.has(key));
});

test("documents and covers of what is shown: the owner uploads them; whoever sees the profile reads them while shown", async () => {
  const ana = await token(ANA);
  const bruno = await token(BRUNO);
  tokens.set(bruno, BRUNO);
  blockedFor.clear();
  const doc = new Uint8Array([80, 75, 3, 4, 1, 2]);
  const docKey = `${ANA}/docs/AbCdEf123456-${sha(doc)}.docx`;
  assert.equal((await call("PUT", docKey, ana, doc, "application/octet-stream")).status, 201, "any type: it's a copy of a document");
  assert.equal((await call("PUT", docKey, bruno, doc, "application/octet-stream")).status, 403, "only the owner");
  const cover = new Uint8Array([1, 1, 2, 3]);
  const coverKey = `${ANA}/portadas/f-Carpeta1234-${sha(cover)}.png`;
  assert.equal((await call("PUT", coverKey, ana, cover, "image/png")).status, 201);
  assert.equal((await call("PUT", `${ANA}/portadas/f-Carpeta1234-${sha(cover)}.png`, ana, cover, "image/gif")).status, 415, "a cover is an image of its type");
  assert.equal((await call("GET", docKey, bruno)).status, 404, "not shown yet");
  published.docs.push({ owner: ANA, content_key: docKey });
  published.folders.push({ owner: ANA, cover_key: coverKey });
  const read = await call("GET", docKey, bruno);
  assert.equal(read.status, 200);
  assert.equal(read.headers.get("content-disposition"), "attachment", "never shown as a page");
  assert.deepEqual(new Uint8Array(await read.arrayBuffer()), doc);
  assert.equal((await call("GET", coverKey, bruno)).status, 200);
  blockedFor.add(`${BRUNO}>${ANA}`);
  assert.equal((await call("GET", docKey, bruno)).status, 404, "across a block it isn't there");
  assert.ok(MAX_DOC_BYTES >= 20 * 1024 * 1024);
  const big = new Uint8Array(MAX_DOC_BYTES + 1);
  assert.equal((await call("PUT", `${ANA}/docs/AbCdEf123456-${sha(big)}.docx`, ana, big, "application/octet-stream")).status, 413);
});

test("the banner and the background can be a short video (mp4 or webm); the photo and the covers can't", async () => {
  store.clear();
  const ana = await token(ANA);
  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 1, 2, 3]);
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 9]);
  const kMp4 = `${ANA}/perfil/background-${sha(mp4)}.mp4`;
  const kWebm = `${ANA}/perfil/banner-${sha(webm)}.webm`;
  assert.equal((await call("PUT", kMp4, ana, mp4, "video/mp4")).status, 201);
  assert.equal((await call("PUT", kWebm, ana, webm, "video/webm")).status, 201);
  // What claims to be a video but isn't one, or has another type than its name says.
  const fake = new Uint8Array(40).fill(7);
  assert.equal((await call("PUT", `${ANA}/perfil/banner-${sha(fake)}.mp4`, ana, fake, "video/mp4")).status, 415, "not an mp4");
  assert.equal((await call("PUT", kMp4, ana, mp4, "video/webm")).status, 415, "type and name differ");
  // The photo and the covers are images only.
  assert.equal((await call("PUT", `${ANA}/perfil/avatar-${sha(mp4)}.mp4`, ana, mp4, "video/mp4")).status, 404, "no video as the photo");
  assert.equal((await call("PUT", `${ANA}/portadas/d-Doc12345-${sha(mp4)}.mp4`, ana, mp4, "video/mp4")).status, 404, "no video as a cover");
  // Over 5 MB, a video too.
  const big = new Uint8Array(MAX_BYTES + 1);
  big.set(mp4);
  assert.equal((await call("PUT", `${ANA}/perfil/banner-${sha(big)}.mp4`, ana, big, "video/mp4")).status, 413);
  // Whoever sees the profile reads it, with its type.
  const bruno = await token(BRUNO);
  tokens.set(bruno, BRUNO);
  blockedFor.delete(`${BRUNO}>${ANA}`);
  profiles.set(ANA, { avatar_key: null, banner_key: kWebm, background_key: kMp4 });
  const res = await call("GET", kMp4, bruno);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "video/mp4");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), mp4);
});

test("the alarm clock touches the database every few hours and never throws", async () => {
  despertares.length = 0;
  nubeDormida = false;
  const esperas: Promise<unknown>[] = [];
  await worker.scheduled({}, env, { waitUntil: (p: Promise<unknown>) => esperas.push(p) });
  await Promise.all(esperas);
  assert.deepEqual(despertares, [{ method: "POST", apikey: "sb_publishable_prueba" }]);
  assert.deepEqual(await despertar(env), { ok: true, status: 200, respuesta: '"2026-12-14T15:00:00+00:00"' });
  // With the cloud asleep (or unreachable) it says so in the log instead of failing.
  nubeDormida = true;
  const r = await despertar(env);
  assert.equal(r.ok, false);
  assert.equal(r.status, 503);
  assert.equal((await despertar({ ...env, SUPABASE_URL: "http://[::1" })).ok, false);
});
