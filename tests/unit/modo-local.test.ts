/**
 * Modo local (0.4.1): the desktop app without a Google account. «Usar sin cuenta» opens the PC's
 * Usuario local (no entrance, no social side); entering with Google from there takes everything to
 * the account: the Usuario local becomes a new account, or its folders and documents are copied
 * into an account this PC already had. Supabase is simulated (fetch).
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MI_ESPACIO_ESCRITORIO = "1";
process.env.APP_URL = "http://localhost:47100";
process.env.SUPABASE_URL = "https://nube.test";
process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_prueba";
process.env.MIISEIK_FILES_URL = "https://archivos.test";
delete process.env.MIISEIK_DOCUMENTOS;
delete process.env.SOCIAL_LOGIN;
delete process.env.SOCIAL_CLOUD;
delete process.env.MIISEIK_PIN_PRUEBA;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { NextRequest } from "next/server";

const ANA = "11111111-1111-4111-8111-111111111111";
const BRUNO = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
const profiles = new Map<string, Row>();
const codes = new Map<string, { challenge: string; user: Row }>();
const respond = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const me = (headers.authorization ?? "").replace(/^Bearer a-/, "").replace(/-\d+$/, "");
  const method = init.method ?? "GET";
  if (url.origin === "https://archivos.test") return method === "PUT" ? respond(201, { key: url.pathname }) : respond(404, {});
  const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
  const path = url.pathname;
  if (path === "/auth/v1/token" && url.searchParams.get("grant_type") === "pkce") {
    const c = codes.get(String(body.auth_code));
    if (!c || crypto.createHash("sha256").update(String(body.code_verifier)).digest("base64url") !== c.challenge) return respond(400, { error: "invalid_grant" });
    return respond(200, { access_token: `a-${c.user.id}-1`, refresh_token: `r-${c.user.id}-1`, expires_in: 3600, user: c.user });
  }
  if (path === "/auth/v1/logout") return new Response(null, { status: 204 });
  if (path === "/rest/v1/app_config") return respond(200, []);
  if (path === "/rest/v1/profiles") {
    if (method === "POST") {
      profiles.set(body.id, { avatar_url: null, avatar_key: null, banner_key: null, background_key: null, ...body });
      return respond(201);
    }
    if (method === "PATCH") {
      Object.assign(profiles.get(me) ?? {}, body);
      return respond(204);
    }
    const id = (url.searchParams.get("id") ?? "").replace(/^eq\./, "");
    return respond(200, profiles.has(id) ? [profiles.get(id)] : []);
  }
  if (path === "/rest/v1/profile_details") return method === "GET" ? respond(200, []) : respond(201);
  if (path === "/rest/v1/rpc/follow_counts") return respond(200, [{ followers: 0, following: 0 }]);
  return respond(200, []);
}) as typeof fetch;

function request(path: string, body?: unknown, method = "POST"): NextRequest {
  return {
    method,
    headers: new Headers({ origin: "http://localhost:47100", "content-type": "application/json" }),
    nextUrl: new URL(`http://localhost:47100${path}`),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest;
}

async function enterWithGoogle(id: string, email: string, code: string) {
  const { localUser } = await import("../../src/server/session");
  const { socialStartUrl, finishSocialLogin } = await import("../../src/server/cloud/session");
  const u = localUser();
  const start = new URL(socialStartUrl(u, "/"));
  codes.set(code, {
    challenge: start.searchParams.get("code_challenge")!,
    user: { id, email, user_metadata: { full_name: email.split("@")[0] }, app_metadata: { provider: "google", providers: ["google"] } },
  });
  const state = new URL(start.searchParams.get("redirect_to")!).searchParams.get("state")!;
  await finishSocialLogin(u, new URLSearchParams({ state, code }));
  return localUser();
}

/** Route handlers take the route's params as a second argument (none here). */
const NO_PARAMS = { params: Promise.resolve({}) } as never;

const png = (n: number, seed = 0) => {
  const b = Buffer.alloc(n, seed);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b;
};
const txt = (s: string) => Buffer.from(s, "utf8");

test("«Usar sin cuenta» on a new PC: no entrance, no social side, and entering with Google turns it into the account", async () => {
  const { localUser } = await import("../../src/server/session");
  const { mustSignIn, isGuest, guestBlocked } = await import("../../src/server/cloud/gate");
  const { sessionDTO } = await import("../../src/server/server-user");
  const { requireUser } = await import("../../src/server/http");
  const ws = await import("../../src/server/workspace");
  const cuentas = await import("../../src/app/api/cuentas/route");

  const first = localUser();
  assert.ok(mustSignIn(first.id), "a new PC starts at the entrance");
  const res = await cuentas.POST(request("/api/cuentas", { local: true }), NO_PARAMS);
  assert.equal(res.status, 200);
  const guest = localUser();
  assert.equal(guest.id, first.id, "the PC's Usuario local is modo local");
  assert.ok(isGuest(guest.id));
  assert.equal(mustSignIn(guest.id), false, "no entrance in modo local");
  const s = sessionDTO(guest);
  assert.equal(s.guest, true);
  assert.equal(s.account, false, "no people search");
  assert.equal(s.pinAvailable, false, "no PIN: there is no Google account to get it back");
  assert.equal(s.profileSetup, true, "it doesn't ask for a @username");

  // The social side answers 403 (own profile works).
  assert.ok(guestBlocked(guest.id, "/api/people"));
  assert.ok(guestBlocked(guest.id, "/api/followers"));
  assert.ok(guestBlocked(guest.id, "/api/people/otra/follow"));
  assert.equal(guestBlocked(guest.id, `/api/people/${guest.id}`), false);
  assert.equal(guestBlocked(guest.id, "/api/folders"), false);
  assert.throws(() => requireUser(request("/api/people?q=ana", undefined, "GET")), (e: { status?: number; code?: string }) => e.status === 403 && e.code === "guest_mode");

  const folder = await ws.createFolder(guest, "Apuntes");
  await ws.uploadDocument(guest, folder.id, "Clase 1.txt", txt("hola"));

  const ana = await enterWithGoogle(ANA, "ana@gmail.com", "c-ana");
  assert.equal(ana.id, guest.id, "the Usuario local became Ana's account: nothing copied");
  assert.equal(ana.email, "ana@gmail.com");
  assert.equal(isGuest(ana.id), false);
  assert.equal(mustSignIn(ana.id), false);
  assert.deepEqual(ws.listFolders(ana, "manual").map((f) => f.name), ["Apuntes"]);
});

test("modo local again, then entering with an account this PC already has: folders, subfolders, documents and covers move into it", async () => {
  const { localUser } = await import("../../src/server/session");
  const { isGuest, mustSignIn } = await import("../../src/server/cloud/gate");
  const { socialLogout } = await import("../../src/server/cloud/session");
  const ws = await import("../../src/server/workspace");
  const cuentas = await import("../../src/app/api/cuentas/route");

  const ana = localUser();
  assert.equal(ana.email, "ana@gmail.com");
  await ws.createFolder(ana, "Facultad");
  await socialLogout(ana);
  assert.ok(mustSignIn(ana.id), "Ana closed her session: back to the entrance");

  // A new Usuario local, with its own store (Ana's documents aren't in it).
  await cuentas.POST(request("/api/cuentas", { local: true }), NO_PARAMS);
  const guest = localUser();
  assert.notEqual(guest.id, ana.id);
  assert.ok(isGuest(guest.id));
  assert.deepEqual(ws.listFolders(guest, "manual"), [], "modo local doesn't see Ana's things");

  const fac = await ws.createFolder(guest, "Facultad");
  const sub = await ws.createFolder(guest, "Física", fac.id);
  await ws.setCover(guest, "folder", fac.id, png(300, 1), "image/png");
  const d1 = await ws.uploadDocument(guest, fac.id, "Resumen.txt", txt("resumen de historia"));
  await ws.setCover(guest, "document", d1.id, png(200, 2), "image/png");
  await ws.uploadDocument(guest, sub.id, "Ejercicios.md", txt("# ejercicios"));
  const otra = await ws.createFolder(guest, "Ideas");
  const borrado = await ws.uploadDocument(guest, otra.id, "Borrador.txt", txt("x"));
  await ws.deleteDocument(guest, borrado.id);

  // Ana enters again from modo local: everything goes to her account.
  const back = await enterWithGoogle(ANA, "ana@gmail.com", "c-ana-2");
  assert.equal(back.id, ana.id, "it's Ana's account, not a new one");
  const top = ws.listFolders(back, "manual").map((f) => f.name).sort();
  assert.deepEqual(top, ["Apuntes", "Facultad", "Facultad (modo local)", "Ideas"], "a name she already had gets «(modo local)»");
  const moved = ws.listFolders(back, "manual").find((f) => f.name === "Facultad (modo local)")!;
  assert.ok(moved.coverVersion, "with its cover");
  const inside = ws.listSubfolders(back, moved.id, "manual");
  assert.deepEqual(inside.map((f) => f.name), ["Física"]);
  const docs = ws.listDocuments(back, moved.id, "manual");
  assert.deepEqual(docs.map((d) => d.fileName), ["Resumen.txt"]);
  assert.ok(docs[0].coverVersion, "the document's cover too");
  assert.equal((await ws.documentContent(back, docs[0].id)).bytes.toString("utf8"), "resumen de historia");
  assert.deepEqual(ws.listDocuments(back, inside[0].id, "manual").map((d) => d.title), ["Ejercicios"]);
  const ideas = ws.listFolders(back, "manual").find((f) => f.name === "Ideas")!;
  assert.deepEqual(ws.listDocuments(back, ideas.id, "manual"), [], "what was in modo local's Papelera doesn't come");

  // Modo local is left empty (its Papelera too).
  assert.deepEqual(ws.allFolders(guest), []);
  assert.deepEqual(ws.allDocuments(guest), []);
  const { listTrash } = await import("../../src/server/papelera");
  const trash = await listTrash(guest);
  assert.equal(trash.items.length, 0);
});

test("from an account, «Cambiar de cuenta» › modo local and back to the account: nothing is mixed", async () => {
  const { localUser } = await import("../../src/server/session");
  const { isGuest } = await import("../../src/server/cloud/gate");
  const ws = await import("../../src/server/workspace");
  const cuentas = await import("../../src/app/api/cuentas/route");
  const { listAccounts } = await import("../../src/server/cloud/accounts");

  const bruno = await enterWithGoogle(BRUNO, "bruno@gmail.com", "c-bruno");
  assert.equal(bruno.email, "bruno@gmail.com");
  await cuentas.POST(request("/api/cuentas", { local: true }), NO_PARAMS);
  const guest = localUser();
  assert.ok(isGuest(guest.id));
  assert.ok(
    listAccounts(guest).every((a) => !a.current),
    "the Usuario local isn't in the list of accounts",
  );
  await ws.createFolder(guest, "Solo acá");
  await cuentas.POST(request("/api/cuentas", { id: bruno.id }), NO_PARAMS);
  assert.equal(localUser().id, bruno.id);
  assert.deepEqual(ws.listFolders(bruno, "manual").map((f) => f.name), [], "Bruno doesn't get modo local's folders by switching");
  await cuentas.POST(request("/api/cuentas", { local: true }), NO_PARAMS);
  assert.deepEqual(ws.listFolders(localUser(), "manual").map((f) => f.name), ["Solo acá"], "modo local keeps its own");
});
