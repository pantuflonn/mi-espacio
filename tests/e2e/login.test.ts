/**
 * Google sign-in end to end, in Drive mode, with Google's token and userinfo endpoints served by
 * the fake (GOOGLE_OAUTH_TOKEN_URL, GOOGLE_USERINFO_URL). Signing in (identity only) and the
 * Drive permission are separate consents. The owner of the test database is dueno@example.com
 * (tests/fake-google/seed.ts), whose Drive is already connected.
 */
import { test } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL ?? "http://localhost:3001";
const ORIGIN = new URL(BASE).origin;

async function start(kind: "login" | "drive", returnTo = "/carpeta/abc", cookie?: string) {
  const res = await fetch(`${BASE}/api/auth/google/start?kind=${kind}&returnTo=${encodeURIComponent(returnTo)}`, { redirect: "manual", headers: cookie ? { Cookie: cookie } : {} });
  assert.equal(res.status, 307);
  const google = new URL(res.headers.get("location")!);
  assert.equal(google.origin + google.pathname, process.env.GOOGLE_AUTH_URL ?? "https://accounts.google.com/o/oauth2/v2/auth");
  return google;
}

async function callback(state: string, code: string, cookie?: string) {
  return fetch(`${BASE}/api/auth/google/callback?state=${state}&code=${code}`, { redirect: "manual", headers: cookie ? { Cookie: cookie } : {} });
}

const loginCode = (g: URL, who: string) => `login.${who}.${g.searchParams.get("nonce")}`;

test("signing in asks only who you are: openid email profile, PKCE, nonce, state, no stored access", async () => {
  const g = await start("login");
  assert.equal(g.searchParams.get("scope"), "openid email profile");
  assert.equal(g.searchParams.get("redirect_uri"), `${BASE}/api/auth/google/callback`);
  assert.equal(g.searchParams.get("code_challenge_method"), "S256");
  assert.ok(g.searchParams.get("code_challenge"));
  assert.equal(g.searchParams.get("access_type"), null);
  assert.ok((g.searchParams.get("nonce") ?? "").length > 20);
  assert.ok((g.searchParams.get("state") ?? "").length > 20);
});

test("the owner signs in: session cookie (httpOnly, SameSite) and back to where they were", async () => {
  const g = await start("login", "/carpeta/abc");
  const res = await callback(g.searchParams.get("state")!, loginCode(g, "dueno"));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get("location"), `${BASE}/carpeta/abc`, "Drive already connected: straight back");
  const cookie = res.headers.get("set-cookie") ?? "";
  assert.match(cookie, /ws_session=[\w-]{20,}/);
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=lax/i);
  const token = /ws_session=([\w-]+)/.exec(cookie)![1];
  const session = await (await fetch(`${BASE}/api/session`, { headers: { Cookie: `ws_session=${token}` } })).json();
  assert.equal(session.user.email, "dueno@example.com");
  assert.equal(session.drive.connected, true);
  assert.equal(session.login, "google");
  // The Drive consent is its own request: drive.file (plus who), with offline access.
  const d = await start("drive", "/conexiones", `ws_session=${token}`);
  assert.equal(d.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/drive.file");
  assert.equal(d.searchParams.get("access_type"), "offline");
  assert.equal(d.searchParams.get("login_hint"), "dueno@example.com");
  // Logging out ends that session.
  await fetch(`${BASE}/api/auth/logout`, { method: "POST", headers: { Cookie: `ws_session=${token}`, Origin: ORIGIN } });
  assert.equal((await fetch(`${BASE}/api/session`, { headers: { Cookie: `ws_session=${token}` } })).status, 401);
});

test("another Google account is refused", async () => {
  const g = await start("login");
  const res = await callback(g.searchParams.get("state")!, loginCode(g, "intruso"));
  assert.match(new URL(res.headers.get("location")!).searchParams.get("error") ?? "", /La cuenta intruso@example.com no está autorizada/);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("connecting Drive without granting the Drive permission is refused with an explanation", async () => {
  const g = await start("login");
  const token = /ws_session=([\w-]+)/.exec((await callback(g.searchParams.get("state")!, loginCode(g, "dueno"))).headers.get("set-cookie") ?? "")![1];
  const d = await start("drive", "/conexiones", `ws_session=${token}`);
  const res = await callback(d.searchParams.get("state")!, "noscope", `ws_session=${token}`);
  const to = new URL(res.headers.get("location")!);
  assert.equal(to.pathname, "/conexiones");
  assert.match(to.searchParams.get("error") ?? "", /permiso de Google Drive/);
  // Someone else's browser can't finish this person's Drive connection.
  const d2 = await start("drive", "/conexiones", `ws_session=${token}`);
  const stolen = await callback(d2.searchParams.get("state")!, "owner");
  assert.match(new URL(stolen.headers.get("location")!).searchParams.get("error") ?? "", /./);
});

test("a forged or replayed state is refused", async () => {
  const g = await start("login");
  const state = g.searchParams.get("state")!;
  assert.match((await callback("forged", loginCode(g, "dueno"))).headers.get("location") ?? "", /login\?error=/);
  await callback(state, loginCode(g, "dueno"));
  const replay = await callback(state, loginCode(g, "dueno"));
  assert.match(replay.headers.get("location") ?? "", /login\?error=/);
  assert.equal(replay.headers.get("set-cookie"), null);
});
