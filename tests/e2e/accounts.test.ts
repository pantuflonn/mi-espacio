/**
 * Accounts, connections, profiles and where documents are kept, against a running server in
 * local mode with accounts on (Google configured), Google/Discord/Steam served by the fakes:
 *   node --import tsx tests/fake-google/drive-server.ts       (PORT=4010)
 *   node --import tsx tests/fake-services/server.ts           (PORT=4020)
 *   STORAGE_MODE=local ALLOW_LOCAL_MODE=1 GOOGLE_CLIENT_ID=… ALLOWED_EMAILS=ana@example.com,bruno@example.com … npm start
 *   BASE_URL=http://localhost:3400 node --import tsx --test tests/e2e/accounts.test.ts
 * (tests/start-accounts-env.sh starts all of it.)
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL ?? "http://localhost:3400";
const GOOGLE = process.env.FAKE_GOOGLE ?? "http://127.0.0.1:4010";
const SERVICES = process.env.FAKE_SERVICES ?? "http://127.0.0.1:4020";
const ORIGIN = new URL(BASE).origin;

type Jar = { cookie: string };

async function call(jar: Jar | null, path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  headers.set("Origin", ORIGIN);
  if (jar?.cookie) headers.set("Cookie", jar.cookie);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  return fetch(BASE + path, { ...init, headers, body, redirect: "manual" });
}

async function api<T = any>(jar: Jar | null, path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const res = await call(jar, path, init);
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${text}`), { status: res.status, body: text });
  return (text ? JSON.parse(text) : undefined) as T;
}

async function status(jar: Jar | null, path: string, init: RequestInit & { json?: unknown } = {}): Promise<number> {
  const res = await call(jar, path, init);
  await res.arrayBuffer();
  return res.status;
}

/** «Continuar con Google» for a test account: start → (Google) → callback. Returns the redirect too. */
async function googleLogin(name: string, opts: { unverified?: boolean; badNonce?: boolean } = {}): Promise<{ jar: Jar; location: string }> {
  const start = await call(null, "/api/auth/google/start?kind=login&returnTo=%2Fperfil");
  assert.equal(start.status, 307);
  const auth = new URL(start.headers.get("location")!);
  assert.equal(auth.searchParams.get("scope"), "openid email profile", "signing in asks only for identity");
  assert.equal(auth.searchParams.get("access_type"), null);
  const state = auth.searchParams.get("state")!;
  const nonce = opts.badNonce ? "otro" : auth.searchParams.get("nonce")!;
  const cb = await call(null, `/api/auth/google/callback?state=${state}&code=login.${name}.${nonce}${opts.unverified ? ".unverified" : ""}`);
  const setCookie = cb.headers.get("set-cookie") ?? "";
  const m = /ws_session=([^;]+)/.exec(setCookie);
  return { jar: { cookie: m ? `ws_session=${m[1]}` : "" }, location: cb.headers.get("location") ?? "" };
}

/** The `error` a redirect carries, as the page shows it. */
function errorIn(location: string | null): string {
  return new URL(location ?? "/", BASE).searchParams.get("error") ?? "";
}

let ana: Jar;
let bruno: Jar;
let anaId = "";
let brunoId = "";
let folderA = "";
let docA = "";
let docPrivate = "";

test("without a session the app asks to sign in", async () => {
  assert.equal(await status(null, "/api/folders"), 401);
  const page = await call(null, "/");
  assert.ok([307, 308].includes(page.status) && page.headers.get("location")!.includes("/login"));
  const login = await (await fetch(`${BASE}/login`)).text();
  assert.match(login, /Continuar con Google/);
});

test("sign in with Google: identity only, a session cookie, and the checks that refuse bad answers", async () => {
  const a = await googleLogin("ana");
  assert.ok(a.jar.cookie, "session cookie set");
  assert.equal(new URL(a.location, BASE).pathname, "/perfil", "back where the person was going");
  ana = a.jar;
  const me = await api(ana, "/api/session").catch(() => null);
  void me;
  const account = await api(ana, "/api/account");
  assert.equal(account.email, "ana@example.com");
  assert.deepEqual(account.identities.map((i: { provider: string }) => i.provider), ["google"]);
  assert.ok(account.createdAt > 0);
  anaId = account.id;
  // Signing in gave no access to Drive or Gmail.
  const conns = await api(ana, "/api/connections");
  assert.equal(conns.find((c: any) => c.id === "google-drive").state, "disconnected");
  assert.equal(conns.find((c: any) => c.id === "gmail").state, "disconnected");

  const b = await googleLogin("bruno");
  bruno = b.jar;
  brunoId = (await api(bruno, "/api/account")).id;
  assert.notEqual(anaId, brunoId);

  const intruder = await googleLogin("intruso");
  assert.equal(intruder.jar.cookie, "", "an account not allowed gets no session");
  assert.match(errorIn(intruder.location), /no está autorizada/);
  const unverified = await googleLogin("bruno", { unverified: true });
  assert.equal(unverified.jar.cookie, "");
  const nonce = await googleLogin("ana", { badNonce: true });
  assert.equal(nonce.jar.cookie, "", "an ID token for another sign-in is refused");
  // A state works once.
  const start = await call(null, "/api/auth/google/start?kind=login");
  const auth = new URL(start.headers.get("location")!);
  const once = `/api/auth/google/callback?state=${auth.searchParams.get("state")}&code=login.ana.${auth.searchParams.get("nonce")}`;
  assert.ok(/ws_session=/.test((await call(null, once)).headers.get("set-cookie") ?? ""));
  assert.ok(!/ws_session=[^;]/.test((await call(null, once)).headers.get("set-cookie") ?? ""), "replayed callback refused");
});

test("each account sees only its own folders and documents", async () => {
  folderA = (await api(ana, "/api/folders", { method: "POST", json: { name: "Escritos de Ana" } })).id;
  docA = (await api(ana, `/api/folders/${folderA}/documents`, { method: "POST", json: { title: "Violet" } })).id;
  docPrivate = (await api(ana, `/api/folders/${folderA}/documents`, { method: "POST", json: { title: "Diario privado" } })).id;
  assert.deepEqual((await api(bruno, "/api/folders")).folders, []);
  for (const [path, method] of [
    [`/api/folders/${folderA}`, "GET"],
    [`/api/folders/${folderA}/documents`, "GET"],
    [`/api/documents/${docA}`, "GET"],
    [`/api/documents/${docA}/content`, "GET"],
    [`/api/documents/${docA}/revisions`, "GET"],
    [`/api/documents/${docA}`, "DELETE"],
    [`/api/folders/${folderA}`, "DELETE"],
  ] as const) {
    assert.equal(await status(bruno, path, { method }), 404, `${method} ${path} is not Bruno's`);
  }
  assert.equal(await status(bruno, `/api/documents/${docA}/content?baseVersion=1`, { method: "PUT", body: "x", headers: { "Content-Type": "application/octet-stream" } }), 404);
  assert.equal(await status(bruno, `/api/documents/${docA}/storage`, { method: "PUT", json: { choice: "local" } }), 404);
  assert.equal(await status(bruno, `/api/documents/${docA}`, { method: "PATCH", json: { title: "hackeado" } }), 404);
  assert.equal((await api(ana, `/api/documents/${docA}`)).title, "Violet");
  assert.deepEqual((await api(bruno, "/api/search?q=Violet")).documents, []);
  assert.deepEqual(await api(bruno, "/api/documents"), []);
});

test("profiles: bio, follow and unfollow, lists, and what others can see", async () => {
  await api(ana, "/api/profile", { method: "PATCH", json: { name: "Ana", bio: "Escribo sobre Violet Evergarden.\nY otras cosas." } });
  let p = await api(bruno, `/api/people/${anaId}`);
  assert.equal(p.bio, "Escribo sobre Violet Evergarden.\nY otras cosas.");
  assert.equal(p.isMe, false);
  assert.equal(JSON.stringify(p).includes("ana@example.com"), false, "the email is not part of the public profile");
  p = await api(bruno, `/api/people/${anaId}/follow`, { method: "POST" });
  assert.equal(p.followers, 1);
  assert.equal(p.iFollow, true);
  assert.equal((await api(bruno, `/api/people/${brunoId}`)).following, 1);
  assert.deepEqual((await api(ana, `/api/people/${anaId}/followers`)).map((x: any) => x.id), [brunoId]);
  assert.equal((await api(ana, `/api/people/${brunoId}`)).followsMe, true);
  assert.equal(await status(ana, `/api/people/${anaId}/follow`, { method: "POST" }), 400, "can't follow yourself");
  p = await api(bruno, `/api/people/${anaId}/follow`, { method: "DELETE" });
  assert.equal(p.followers, 0);
  await api(bruno, `/api/people/${anaId}/follow`, { method: "POST" });
  assert.deepEqual((await api(bruno, "/api/people?q=an")).map((x: any) => x.displayName), ["Ana"]);
  assert.equal(await status(bruno, "/api/people/noexiste123"), 404);
  assert.equal(await status(null, `/api/people/${anaId}`), 401, "profiles need a session");
});

test("showcase: up to four of your documents; others read them, can't change them or reach the rest", async () => {
  // Some real content in the showcased document.
  const bytes = await (await call(ana, `/api/documents/${docA}/content`)).arrayBuffer();
  assert.ok(bytes.byteLength > 0);
  assert.equal(await status(ana, "/api/profile/showcase", { method: "PUT", json: { ids: [docA, docA, docA, docA, docPrivate] } }), 200, "duplicates collapse");
  assert.equal(await status(ana, "/api/profile/showcase", { method: "PUT", json: { ids: ["a1", "a2", "a3", "a4", "a5"] } }), 400, "more than four refused");
  const items = await api(ana, "/api/profile/showcase", { method: "PUT", json: { ids: [docA] } });
  assert.deepEqual(items.map((i: any) => i.title), ["Violet"]);
  const brunoDoc = (await api(bruno, `/api/folders/${(await api(bruno, "/api/folders", { method: "POST", json: { name: "B" } })).id}/documents`, { method: "POST", json: { title: "De Bruno" } })).id;
  assert.equal(await status(ana, "/api/profile/showcase", { method: "PUT", json: { ids: [brunoDoc] } }), 404, "only your own documents");

  const prof = await api(bruno, `/api/people/${anaId}`);
  assert.deepEqual(prof.showcase.map((s: any) => s.id), [docA]);
  const read = await call(bruno, `/api/people/${anaId}/showcase/${docA}/content`);
  assert.equal(read.status, 200);
  assert.equal(Buffer.from(await read.arrayBuffer()).equals(Buffer.from(bytes)), true, "the same content Ana has");
  assert.equal(await status(bruno, `/api/people/${anaId}/showcase/${docPrivate}/content`), 404, "a document not in the showcase stays private");
  assert.equal(await status(bruno, `/api/people/${anaId}/showcase/${docA}/content`, { method: "PUT", body: "x" }), 405, "no way to write through the showcase");
  assert.equal(await status(bruno, `/api/documents/${docA}/content?baseVersion=1`, { method: "PUT", body: "x", headers: { "Content-Type": "application/octet-stream" } }), 404);
  assert.equal((await api(ana, `/api/documents/${docA}`)).contentVersion, 1, "nothing changed Ana's document");
  // Deleting the document takes it out of the showcase.
  const tmp = (await api(ana, `/api/folders/${folderA}/documents`, { method: "POST", json: { title: "Borrador" } })).id;
  await api(ana, "/api/profile/showcase", { method: "PUT", json: { ids: [docA, tmp] } });
  await api(ana, `/api/documents/${tmp}`, { method: "DELETE" });
  assert.deepEqual((await api(bruno, `/api/people/${anaId}`)).showcase.map((s: any) => s.id), [docA]);
});

test("sessions: listed, closed elsewhere, and signing out ends this one", async () => {
  const second = (await googleLogin("ana")).jar;
  const list = (await api(ana, "/api/sessions")).sessions;
  assert.ok(list.length >= 2);
  assert.equal(list.filter((s: any) => s.current).length, 1);
  assert.equal(await status(bruno, `/api/sessions/${list.find((s: any) => !s.current).id}`, { method: "DELETE" }), 404, "not Bruno's to close");
  const { closed } = await api(ana, "/api/sessions/others", { method: "DELETE" });
  assert.ok(closed >= 1);
  assert.equal(await status(second, "/api/folders"), 401, "the other session was closed");
  await api(second, "/api/auth/logout", { method: "POST" });
  const third = (await googleLogin("ana")).jar;
  await api(third, "/api/auth/logout", { method: "POST" });
  assert.equal(await status(third, "/api/folders"), 401);
  assert.equal(await status(ana, "/api/folders"), 200);
});

test("Conexiones: real states; services not built yet are never shown as connected", async () => {
  const list = await api(ana, "/api/connections");
  const by = (id: string) => list.find((c: any) => c.id === id);
  assert.deepEqual(list.map((c: any) => c.id), ["google-drive", "gmail", "google-classroom", "outlook", "discord", "steam"]);
  assert.equal(by("outlook").state, "soon");
  assert.equal(by("google-classroom").state, "soon");
  assert.equal(by("outlook").connectUrl, null);
  assert.equal(by("discord").state, "disconnected");
  assert.equal(by("steam").state, "disconnected");
  assert.equal(JSON.stringify(list).includes("token"), false, "no token reaches the browser");
  assert.equal(await status(ana, "/api/connections/outlook/start"), 307);
  assert.match(errorIn((await call(ana, "/api/connections/outlook/start")).headers.get("location")), /Todavía no está disponible/);
});

test("Discord: OAuth2 connect, shown on the profile, one account per user, refresh, disconnect revokes", async () => {
  const start = await call(ana, "/api/connections/discord/start");
  const auth = new URL(start.headers.get("location")!);
  assert.equal(auth.origin + auth.pathname, `${SERVICES}/discord/oauth2/authorize`);
  assert.equal(auth.searchParams.get("scope"), "identify");
  assert.equal(auth.searchParams.get("redirect_uri"), `${BASE}/api/connections/discord/callback`);
  const state = auth.searchParams.get("state")!;
  // Bruno can't finish Ana's connection.
  let cb = await call(bruno, `/api/connections/discord/callback?code=dc-ana&state=${state}&iss=${encodeURIComponent(SERVICES)}`);
  assert.ok(errorIn(cb.headers.get("location")), "refused, with a reason");
  const start2 = new URL((await call(ana, "/api/connections/discord/start")).headers.get("location")!);
  cb = await call(ana, `/api/connections/discord/callback?code=dc-ana&state=${start2.searchParams.get("state")}&iss=${encodeURIComponent(SERVICES)}`);
  assert.equal(new URL(cb.headers.get("location")!, BASE).pathname, "/conexiones");
  const dc = await api(ana, "/api/connections/discord");
  assert.equal(dc.state, "connected");
  assert.equal(dc.account.name, "Ana en Discord");
  assert.equal(dc.account.avatarUrl, "https://cdn.discordapp.com/avatars/100000000000000001/abc123.png?size=128");
  assert.deepEqual((await api(bruno, `/api/people/${anaId}`)).connections.map((c: any) => [c.id, c.name]), [["discord", "Ana en Discord"]]);
  // The same Discord account can't be linked to Bruno too.
  const sb = new URL((await call(bruno, "/api/connections/discord/start")).headers.get("location")!);
  cb = await call(bruno, `/api/connections/discord/callback?code=dc-ana&state=${sb.searchParams.get("state")}`);
  assert.match(errorIn(cb.headers.get("location")), /ya está vinculada/);
  // Hidden from the profile, then shown again.
  await api(ana, "/api/connections/discord/profile", { method: "PUT", json: { show: false } });
  assert.deepEqual((await api(bruno, `/api/people/${anaId}`)).connections, []);
  await api(ana, "/api/connections/discord/profile", { method: "PUT", json: { show: true } });
  assert.equal((await api(ana, "/api/connections/discord/refresh", { method: "POST" })).state, "connected");
  const before = (await (await fetch(`${SERVICES}/__stats`)).json()).revoked;
  assert.equal((await api(ana, "/api/connections/discord", { method: "DELETE" })).state, "disconnected");
  assert.equal((await (await fetch(`${SERVICES}/__stats`)).json()).revoked, before + 1, "the token was revoked at Discord");
  assert.deepEqual((await api(bruno, `/api/people/${anaId}`)).connections, []);
});

test("Steam: OpenID sign-in checked with Steam; forged or replayed answers refused", async () => {
  const start = await call(ana, "/api/connections/steam/start");
  const op = new URL(start.headers.get("location")!);
  assert.equal(op.origin + op.pathname, `${SERVICES}/steam/openid/login`);
  assert.equal(op.searchParams.get("openid.mode"), "checkid_setup");
  const returnTo = op.searchParams.get("openid.return_to")!;
  assert.ok(returnTo.startsWith(`${BASE}/api/connections/steam/callback?state=`));
  // The person signs in on Steam; the browser comes back with Steam's signed answer.
  const answer = (await (await fetch(`${SERVICES}/steam/__assert?return_to=${encodeURIComponent(returnTo)}&steamid=76561198000000001`)).json()) as Record<string, string>;
  // A forged SteamID (someone else's) with the same signature: Steam says it's not valid.
  const forged = { ...answer, "openid.claimed_id": "https://steamcommunity.com/openid/id/76561198000000002", "openid.identity": "https://steamcommunity.com/openid/id/76561198000000002" };
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  let cb = await call(ana, `${new URL(returnTo).pathname}${new URL(returnTo).search}&${q(forged)}`);
  assert.ok(errorIn(cb.headers.get("location")), "refused, with a reason");
  assert.equal((await api(ana, "/api/connections/steam")).state, "disconnected");
  // The real answer, with a fresh state.
  const op2 = new URL((await call(ana, "/api/connections/steam/start")).headers.get("location")!);
  const rt2 = op2.searchParams.get("openid.return_to")!;
  const answer2 = (await (await fetch(`${SERVICES}/steam/__assert?return_to=${encodeURIComponent(rt2)}&steamid=76561198000000001`)).json()) as Record<string, string>;
  const back = `${new URL(rt2).pathname}${new URL(rt2).search}&${q(answer2)}`;
  cb = await call(ana, back);
  assert.equal(new URL(cb.headers.get("location")!, BASE).pathname, "/conexiones");
  const st = await api(ana, "/api/connections/steam");
  assert.equal(st.state, "connected");
  assert.match(st.account.name, /^AnaGamer/);
  assert.equal(st.account.id, "76561198000000001");
  // The same answer again: refused (the state works once).
  cb = await call(ana, back);
  assert.ok(errorIn(cb.headers.get("location")), "refused, with a reason");
  const prof = await api(bruno, `/api/people/${anaId}`);
  assert.deepEqual(prof.connections.map((c: any) => c.id), ["steam"]);
});

test("Drive: connected apart from signing in; documents on the PC, in Drive, or both", async () => {
  // Connect Drive (the fake's test account) from Conexiones.
  const start = await call(ana, "/api/auth/google/start?kind=drive&returnTo=%2Fconexiones");
  const auth = new URL(start.headers.get("location")!);
  assert.equal(auth.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/drive.file");
  const cb = await call(ana, `/api/auth/google/callback?state=${auth.searchParams.get("state")}&code=owner`);
  assert.equal(new URL(cb.headers.get("location")!, BASE).pathname, "/conexiones");
  const drive = await api(ana, "/api/connections/google-drive");
  assert.equal(drive.state, "connected");
  assert.equal(drive.drive.saveAll, false);
  assert.equal(drive.drive.primary, false);
  assert.equal((await api(bruno, "/api/connections/google-drive")).state, "disconnected", "Ana's Drive is not Bruno's");

  const doc = await api(ana, `/api/documents/${docA}`);
  assert.equal(doc.storage.choice, "local");
  const filesBefore = (await (await fetch(`${GOOGLE}/__stats`)).json()).files;
  // Both: a copy goes to Drive at once.
  let d = await api(ana, `/api/documents/${docA}/storage`, { method: "PUT", json: { choice: "both" } });
  assert.equal(d.storage.effective, "both");
  assert.equal(d.storage.drive.status, "synced");
  assert.ok((await (await fetch(`${GOOGLE}/__stats`)).json()).files > filesBefore, "the copy (and its folder) are in Drive");
  // A save on the PC is copied to Drive after a short pause.
  const content = Buffer.from(await (await call(ana, `/api/documents/${docA}/content`)).arrayBuffer());
  const saved = await api(ana, `/api/documents/${docA}/content?baseVersion=${d.contentVersion}`, { method: "PUT", body: content, headers: { "Content-Type": "application/octet-stream" } });
  assert.equal(saved.storage.drive.status, "pending");
  for (let i = 0; i < 40 && (await api(ana, `/api/documents/${docA}`)).storage.drive.status !== "synced"; i++) await new Promise((r) => setTimeout(r, 250));
  d = await api(ana, `/api/documents/${docA}`);
  assert.equal(d.storage.drive.status, "synced");
  const copy = await call(ana, `/api/documents/${docA}/drive-copy`);
  assert.equal(Buffer.from(await copy.arrayBuffer()).equals(content), true, "Drive has what the PC has");
  // Only Drive: the PC copy goes; reading and saving use Drive.
  d = await api(ana, `/api/documents/${docA}/storage`, { method: "PUT", json: { choice: "drive" } });
  assert.equal(d.storage.choice, "drive");
  const fromDrive = Buffer.from(await (await call(ana, `/api/documents/${docA}/content`)).arrayBuffer());
  assert.equal(fromDrive.equals(content), true);
  const savedInDrive = await api(ana, `/api/documents/${docA}/content?baseVersion=${d.contentVersion}`, { method: "PUT", body: content, headers: { "Content-Type": "application/octet-stream" } });
  assert.equal(savedInDrive.contentVersion, d.contentVersion + 1);
  assert.equal(savedInDrive.storage.drive.status, "synced");
  // Bruno still can't read it, even through Drive.
  assert.equal(await status(bruno, `/api/documents/${docA}/content`), 404);
  // The showcase still serves it (from Drive).
  assert.equal(await status(bruno, `/api/people/${anaId}/showcase/${docA}/content`), 200);
  // Drive can't be disconnected while a document lives only there.
  assert.equal(await status(ana, "/api/connections/google-drive", { method: "DELETE" }), 409);
  // Back to the PC.
  d = await api(ana, `/api/documents/${docA}/storage`, { method: "PUT", json: { choice: "local" } });
  assert.equal(d.storage.choice, "local");
  assert.equal(Buffer.from(await (await call(ana, `/api/documents/${docA}/content`)).arrayBuffer()).equals(content), true);
  // «Guardar todos los documentos también en Drive»: new documents get a copy by themselves.
  const s = await api(ana, "/api/connections/google-drive/settings", { method: "PUT", json: { saveAll: true } });
  assert.equal(s.drive.saveAll, true);
  const fresh = await api(ana, `/api/folders/${folderA}/documents`, { method: "POST", json: { title: "Nuevo con todo en Drive" } });
  assert.equal(fresh.storage.effective, "both");
  for (let i = 0; i < 40 && (await api(ana, `/api/documents/${fresh.id}`)).storage.drive.status !== "synced"; i++) await new Promise((r) => setTimeout(r, 250));
  assert.equal((await api(ana, `/api/documents/${fresh.id}`)).storage.drive.status, "synced");
  await api(ana, "/api/connections/google-drive/settings", { method: "PUT", json: { saveAll: false } });
  assert.equal((await api(ana, `/api/documents/${fresh.id}`)).storage.effective, "local", "off: back to the PC only (the Drive copy stays there)");
  assert.equal(await status(bruno, "/api/connections/google-drive/settings", { method: "PUT", json: { saveAll: true } }), 409, "Bruno has no Drive connected");
});

test("Drive copy changed outside the app: not overwritten until the user says so", async () => {
  await api(ana, `/api/documents/${docA}/storage`, { method: "PUT", json: { choice: "both" } });
  const d = await api(ana, `/api/documents/${docA}`);
  assert.equal(d.storage.drive.status, "synced");
  // Someone edits the copy in Drive directly (another app, the Drive website).
  const files = (await (await fetch(`${GOOGLE}/drive/v3/files?q=${encodeURIComponent("trashed = false")}&fields=files(id,name)`, { headers: { Authorization: "Bearer fake-access-token" } })).json()) as { files: { id: string; name: string }[] };
  const theCopy = files.files.find((f) => f.name === "Violet.docx")!;
  assert.ok(theCopy, "the copy is in Drive under the document's name");
  const edited = await fetch(`${GOOGLE}/upload/drive/v3/files/${theCopy.id}?uploadType=media`, { method: "PATCH", headers: { Authorization: "Bearer fake-access-token", "Content-Type": "application/octet-stream" }, body: "cambiado en Drive" });
  assert.ok(edited.ok, `edit in Drive: ${edited.status}`);
  const content = Buffer.from(await (await call(ana, `/api/documents/${docA}/content`)).arrayBuffer());
  await api(ana, `/api/documents/${docA}/content?baseVersion=${d.contentVersion}`, { method: "PUT", body: content, headers: { "Content-Type": "application/octet-stream" } });
  let s = "";
  for (let i = 0; i < 40 && (s = (await api(ana, `/api/documents/${docA}`)).storage.drive.status) === "pending"; i++) await new Promise((r) => setTimeout(r, 250));
  assert.equal(s, "conflict");
  assert.equal(Buffer.from(await (await call(ana, `/api/documents/${docA}/drive-copy`)).arrayBuffer()).toString(), "cambiado en Drive", "Drive's version was kept");
  const fixed = await api(ana, `/api/documents/${docA}/storage`, { method: "POST", json: { action: "replace" } });
  assert.equal(fixed.storage.drive.status, "synced");
  assert.equal(Buffer.from(await (await call(ana, `/api/documents/${docA}/drive-copy`)).arrayBuffer()).equals(content), true);
});
