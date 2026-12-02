/**
 * The social side in the cloud (desktop app): entering with Google through Supabase in the
 * browser (PKCE), the profile created the first time from the one on this PC, the session that
 * renews itself, leaving, and the minimum version. Supabase is simulated (fetch).
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MI_ESPACIO_ESCRITORIO = "1";
process.env.APP_URL = "http://localhost:47100";
process.env.SUPABASE_URL = "https://nube.test";
process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_prueba";
delete process.env.MI_ESPACIO_SUPERVISED;
delete process.env.MI_ESPACIO_VERSION;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

interface Call {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

interface CloudUser {
  id: string;
  email: string;
  user_metadata?: Record<string, unknown>;
  app_metadata: { provider: string; providers: string[] };
}

const calls: Call[] = [];
const cloud = {
  taken: new Set<string>(),
  profiles: new Map<string, Record<string, unknown>>(),
  details: new Map<string, Record<string, unknown>>(),
  codes: new Map<string, { challenge: string; user: CloudUser }>(),
  refresh: new Map<string, string>(),
  minVersion: "0.3.0",
};

const respond = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  assert.equal(url.origin, "https://nube.test", "only the project's address");
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  assert.equal(headers.apikey, "sb_publishable_prueba", "always with the public key");
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
  const method = init.method ?? "GET";
  calls.push({ method, path: url.pathname + url.search, headers, body });
  const grant = url.searchParams.get("grant_type");
  if (url.pathname === "/auth/v1/token" && grant === "pkce") {
    const c = cloud.codes.get(String(body?.auth_code));
    if (!c) return respond(400, { error: "invalid_grant", error_description: "Invalid auth code" });
    if (crypto.createHash("sha256").update(String(body?.code_verifier)).digest("base64url") !== c.challenge) {
      return respond(400, { error: "invalid_grant", error_description: "code challenge does not match previously saved code verifier" });
    }
    cloud.codes.delete(String(body?.auth_code));
    cloud.refresh.set("r1", c.user.id);
    return respond(200, { access_token: "a1", refresh_token: "r1", expires_in: 3600, user: c.user });
  }
  if (url.pathname === "/auth/v1/token" && grant === "refresh_token") {
    const uid = cloud.refresh.get(String(body?.refresh_token));
    if (!uid) return respond(400, { error: "invalid_grant", error_description: "Invalid Refresh Token: Already Used" });
    cloud.refresh.delete(String(body?.refresh_token));
    cloud.refresh.set("r2", uid);
    return respond(200, { access_token: "a2", refresh_token: "r2", expires_in: 3600, user: { id: uid } });
  }
  if (url.pathname === "/auth/v1/logout") return new Response(null, { status: 204 });
  if (url.pathname === "/rest/v1/profiles" && method === "GET") {
    const p = cloud.profiles.get((url.searchParams.get("id") ?? "").replace(/^eq\./, ""));
    return respond(200, p ? [{ username: p.username }] : []);
  }
  if (url.pathname === "/rest/v1/profiles" && method === "POST") {
    assert.equal(headers.authorization, "Bearer a1", "as the person, so Row Level Security applies");
    if (cloud.taken.has(String(body?.username))) return respond(409, { code: "23505", message: 'duplicate key value violates unique constraint "profiles_username_key"' });
    cloud.taken.add(String(body?.username));
    cloud.profiles.set(String(body?.id), body ?? {});
    return respond(201);
  }
  if (url.pathname === "/rest/v1/profile_details" && method === "POST") {
    cloud.details.set(String(body?.user_id), body ?? {});
    return respond(201);
  }
  if (url.pathname === "/rest/v1/app_config") return respond(200, [{ key: "min_app_version", value: cloud.minVersion }]);
  return respond(404, { message: `no simulado: ${method} ${url.pathname}` });
}) as typeof fetch;

async function owner() {
  const { localUser, signInWithIdentity } = await import("../../src/server/session");
  const { setPreference } = await import("../../src/server/workspace");
  // A PC that used Google sign-in before: the desktop app opens with that account.
  const ana = signInWithIdentity("google", { subject: "sub-ana", email: "ana@example.com", emailVerified: true, name: "Ana", picture: null });
  setPreference(ana, "profile.name", "Ana López");
  setPreference(ana, "profile.bio", "Escribo cuentos.");
  return localUser();
}

/** What Supabase does after Google: a one-time code tied to the challenge the app sent. */
function googleSaysYes(startUrl: string, code: string, user: CloudUser): string {
  const start = new URL(startUrl);
  cloud.codes.set(code, { challenge: start.searchParams.get("code_challenge")!, user });
  return new URL(start.searchParams.get("redirect_to")!).searchParams.get("state")!;
}

const ANA: CloudUser = {
  id: "uid-ana",
  email: "ana@gmail.com",
  user_metadata: { avatar_url: "https://lh3.googleusercontent.com/a/ana" },
  app_metadata: { provider: "google", providers: ["google"] },
};

test("entering with Google: Supabase in the browser with PKCE, back to this PC, profile created from the local one", async () => {
  const user = await owner();
  const { socialStartUrl, finishSocialLogin, socialStatus } = await import("../../src/server/cloud/session");
  const { usernameOf } = await import("../../src/server/social");
  const start = new URL(socialStartUrl(user, "/ajustes"));
  assert.equal(start.origin + start.pathname, "https://nube.test/auth/v1/authorize");
  assert.equal(start.searchParams.get("provider"), "google");
  assert.equal(start.searchParams.get("code_challenge_method"), "s256");
  const back = new URL(start.searchParams.get("redirect_to")!);
  assert.equal(back.origin + back.pathname, "http://localhost:47100/api/social/callback", "back to this PC's app");

  // Someone else already has the local @username in the cloud.
  const local = usernameOf(user);
  cloud.taken.add(local);
  const state = googleSaysYes(start.href, "code-1", ANA);
  assert.equal(await finishSocialLogin(user, new URLSearchParams({ state, code: "code-1" })), "/ajustes");

  const s = socialStatus(user);
  assert.equal(s.connected, true);
  assert.equal(s.email, "ana@gmail.com");
  assert.equal(s.username, `${local}2`, "the next free one");
  assert.deepEqual(cloud.profiles.get("uid-ana"), { id: "uid-ana", username: `${local}2`, display_name: "Ana López", private: false });
  assert.equal(cloud.details.get("uid-ana")?.bio, "Escribo cuentos.");
  // The state is used once.
  await assert.rejects(finishSocialLogin(user, new URLSearchParams({ state, code: "code-1" })), /venció o no es válida/);
});

test("the session renews itself (keeping the rotated token) and leaving closes it", async () => {
  const user = await owner();
  const { cloudSession, socialLogout, socialStatus } = await import("../../src/server/cloud/session");
  const { connectionTokens } = await import("../../src/server/connections/store");
  const { db } = await import("../../src/server/db");
  assert.deepEqual(await cloudSession(user), { token: "a1", uid: "uid-ana" }, "still valid: no request");
  db().prepare("UPDATE connections SET access_expires_at = 1 WHERE provider = 'miiseik'").run();
  const [a, b] = await Promise.all([cloudSession(user), cloudSession(user)]);
  assert.deepEqual(a, { token: "a2", uid: "uid-ana" });
  assert.deepEqual(b, a, "one renewal for both");
  assert.equal(calls.filter((c) => c.path === "/auth/v1/token?grant_type=refresh_token").length, 1);
  assert.equal(connectionTokens(user.id, "miiseik")?.refresh, "r2");

  // A refresh token that no longer works: enter again.
  db().prepare("UPDATE connections SET access_expires_at = 1 WHERE provider = 'miiseik'").run();
  cloud.refresh.clear();
  await assert.rejects(cloudSession(user), /Volvé a entrar/);
  assert.match(socialStatus(user).error ?? "", /venció/);

  await socialLogout(user);
  assert.equal(socialStatus(user).connected, false);
  assert.equal(socialStatus(user).username, null);
  assert.ok(calls.some((c) => c.path.startsWith("/auth/v1/logout")));
});

test("only Google accounts enter; cancelling in Google says so", async () => {
  const user = await owner();
  const { socialStartUrl, finishSocialLogin, socialStatus } = await import("../../src/server/cloud/session");
  const withEmail = googleSaysYes(socialStartUrl(user, "/ajustes"), "code-2", { id: "uid-x", email: "x@example.com", app_metadata: { provider: "email", providers: ["email"] } });
  await assert.rejects(finishSocialLogin(user, new URLSearchParams({ state: withEmail, code: "code-2" })), /cuenta de Google/);
  assert.equal(socialStatus(user).connected, false);
  const cancelled = new URL(new URL(socialStartUrl(user, "/ajustes")).searchParams.get("redirect_to")!).searchParams.get("state")!;
  await assert.rejects(
    finishSocialLogin(user, new URLSearchParams({ state: cancelled, error: "access_denied", error_description: "The user denied access" })),
    /Cancelaste/,
  );
});

test("minimum version: an older app is asked to update; asked at most twice a day", async () => {
  const { cloudPing, updateNotice, compareVersions } = await import("../../src/server/cloud/ping");
  process.env.MI_ESPACIO_VERSION = "0.2.2";
  await cloudPing(true);
  assert.deepEqual(updateNotice(), { required: true, minVersion: "0.3.0", version: "0.2.2" });
  process.env.MI_ESPACIO_VERSION = "0.3.0";
  assert.equal(updateNotice().required, false);
  assert.equal(compareVersions("0.10.0", "0.9.3"), 1);
  const asked = calls.filter((c) => c.path.startsWith("/rest/v1/app_config")).length;
  await cloudPing();
  assert.equal(calls.filter((c) => c.path.startsWith("/rest/v1/app_config")).length, asked, "not again so soon");
  delete process.env.MI_ESPACIO_VERSION;
});

test("outside the desktop app the social side in the cloud isn't there", async () => {
  const user = await owner();
  const { socialStartUrl, socialStatus } = await import("../../src/server/cloud/session");
  delete process.env.MI_ESPACIO_ESCRITORIO;
  try {
    assert.equal(socialStatus(user).enabled, false);
    assert.throws(() => socialStartUrl(user, "/"), /no está disponible/);
  } finally {
    process.env.MI_ESPACIO_ESCRITORIO = "1";
  }
});
