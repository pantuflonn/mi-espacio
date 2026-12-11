/**
 * The desktop app with its Google account (2-dic): entering is required, the session stays on the
 * PC (also without internet), a PC used without an account becomes that Google account's, the
 * profile goes to the cloud, and people are found and followed there, from any PC. Supabase is
 * simulated (fetch), with the same rules the database applies to these requests.
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MI_ESPACIO_ESCRITORIO = "1";
process.env.APP_URL = "http://localhost:47100";
process.env.SUPABASE_URL = "https://nube.test";
process.env.SUPABASE_PUBLISHABLE_KEY = "sb_publishable_prueba";
process.env.MIISEIK_FILES_URL = "https://archivos.test";
delete process.env.SOCIAL_LOGIN;
delete process.env.SOCIAL_CLOUD;
delete process.env.MI_ESPACIO_SUPERVISED;
delete process.env.MI_ESPACIO_VERSION;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { NextRequest } from "next/server";

const ME = "11111111-1111-4111-8111-111111111111";
const BEA = "22222222-2222-4222-8222-222222222222";
const CAR = "33333333-3333-4333-8333-333333333333";

interface Profile {
  id: string;
  username: string;
  display_name: string;
  avatar_url: string | null;
  private: boolean;
  created_at: string;
}

const cloud = {
  offline: false,
  profiles: new Map<string, Profile>([
    [BEA, { id: BEA, username: "bea.ruiz", display_name: "Beatriz Ruiz", avatar_url: "https://lh3.googleusercontent.com/a/bea", private: false, created_at: "2026-12-01T10:00:00Z" }],
    [CAR, { id: CAR, username: "carla", display_name: "Carla", avatar_url: "https://otro.example/carla.png", private: true, created_at: "2026-12-01T11:00:00Z" }],
  ]),
  bios: new Map<string, string>([[CAR, "Solo para quienes me siguen"]]),
  follows: [] as { follower_id: string; followee_id: string; created_at: string }[],
  requests: [] as { requester_id: string; target_id: string; created_at: string }[],
  blocks: [] as { blocker_id: string; blocked_id: string; created_at: string }[],
  codes: new Map<string, { challenge: string; user: Record<string, unknown> }>(),
  refresh: new Map<string, string>(),
  // The files Worker (R2): what each one shows on the profile, and how many times it was downloaded.
  files: new Map<string, { bytes: Buffer; type: string }>(),
  fileGets: 0,
  // Steam and Discord on each profile (0.4.6): each PC writes its own; seen if the profile can be seen.
  linked: [] as { user_id: string; provider: string; account_id: string; account_name: string; account_url: string | null; avatar_url: string | null; shown: boolean }[],
  // Documents shown on profiles and their comments (0.4.7: the inbox reads them).
  docs: [] as { id: string; owner_id: string; local_id: string; title: string }[],
  comments: [] as { id: string; doc_id: string; author_id: string; parent_id: string | null; body: string; created_at: string; deleted_at: string | null }[],
};
const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex").slice(0, 32);
const keyOf = (p: Profile | undefined) => p as (Profile & { avatar_key?: string | null; banner_key?: string | null; background_key?: string | null }) | undefined;

const respond = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const eq = (url: URL, key: string) => (url.searchParams.get(key) ?? "").replace(/^eq\./, "");
const like = (pattern: string) => new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/_/g, ".")}$`, "i");
const pick = (p: Profile | undefined) => p ?? null;
const denied = () => respond(403, { code: "42501", message: "new row violates row-level security policy" });

globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  if (cloud.offline) throw new TypeError("fetch failed");
  const url = new URL(String(input));
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const me = (headers.authorization ?? "").replace(/^Bearer a-/, "").replace(/-\d+$/, "");
  if (url.origin === "https://archivos.test") {
    const key = decodeURIComponent(url.pathname.replace(/^\/f\//, ""));
    const owner = key.split("/")[0];
    const method = init.method ?? "GET";
    if (!me) return respond(401, { error: "Sesión inválida" });
    if (method === "PUT") {
      if (owner !== me) return respond(403, { error: "Solo el dueño" });
      const bytes = Buffer.from(init.body as Uint8Array);
      if (bytes.length > 5 * 1024 * 1024) return respond(413, { error: "Pesa más de 5 MB" });
      const part = key.split("/").pop()!.split("-")[0];
      for (const k of [...cloud.files.keys()]) if (k.startsWith(`${owner}/perfil/${part}-`)) cloud.files.delete(k);
      cloud.files.set(key, { bytes, type: headers["content-type"] });
      return respond(201, { key });
    }
    if (method === "DELETE") {
      if (owner !== me) return respond(403, { error: "Solo el dueño" });
      cloud.files.delete(key);
      return new Response(null, { status: 204 });
    }
    const p = keyOf(cloud.profiles.get(owner));
    const f = cloud.files.get(key);
    if (!p || ![p.avatar_key, p.banner_key, p.background_key].includes(key) || !f) return respond(404, { error: "No disponible" });
    cloud.fileGets++;
    return new Response(new Uint8Array(f.bytes), { status: 200, headers: { "Content-Type": f.type } });
  }
  assert.equal(headers.apikey, "sb_publishable_prueba");
  const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
  const method = init.method ?? "GET";
  const path = url.pathname;
  const grant = url.searchParams.get("grant_type");
  const rep = (headers.prefer ?? "").includes("return=representation");

  if (path === "/auth/v1/token" && grant === "pkce") {
    const c = cloud.codes.get(String(body.auth_code));
    if (!c || crypto.createHash("sha256").update(String(body.code_verifier)).digest("base64url") !== c.challenge) return respond(400, { error: "invalid_grant" });
    const uid = String(c.user.id);
    cloud.refresh.set(`r-${uid}-1`, uid);
    return respond(200, { access_token: `a-${uid}-1`, refresh_token: `r-${uid}-1`, expires_in: 3600, user: c.user });
  }
  if (path === "/auth/v1/token" && grant === "refresh_token") {
    const uid = cloud.refresh.get(String(body.refresh_token));
    if (!uid) return respond(400, { error: "invalid_grant", error_description: "Invalid Refresh Token: Already Used" });
    cloud.refresh.delete(String(body.refresh_token));
    cloud.refresh.set(`r-${uid}-2`, uid);
    return respond(200, { access_token: `a-${uid}-2`, refresh_token: `r-${uid}-2`, expires_in: 3600, user: { id: uid } });
  }
  if (path === "/auth/v1/logout") return new Response(null, { status: 204 });
  if (path === "/rest/v1/app_config") return respond(200, []);
  assert.ok(me, `${method} ${path}: as the person, so Row Level Security applies`);

  if (path === "/rest/v1/profiles" && method === "GET") {
    const or = url.searchParams.get("or");
    if (or) {
      const m = /^\(username\.ilike\.([^,]+),display_name\.ilike\.([^)]+)\)$/.exec(or);
      assert.ok(m, `search: ${or}`);
      const re = like(m[1]);
      return respond(200, [...cloud.profiles.values()].filter((p) => re.test(p.username) || re.test(p.display_name)));
    }
    const p = cloud.profiles.get(eq(url, "id"));
    return respond(200, p ? [p] : []);
  }
  if (path === "/rest/v1/profiles" && method === "POST") {
    if ([...cloud.profiles.values()].some((p) => p.username === body.username)) return respond(409, { code: "23505", message: 'duplicate key value violates unique constraint "profiles_username_key"' });
    cloud.profiles.set(String(body.id), { avatar_url: null, created_at: "2026-12-02T12:00:00Z", ...(body as Partial<Profile>) } as Profile);
    return respond(201);
  }
  if (path === "/rest/v1/profiles" && method === "PATCH") {
    assert.equal(eq(url, "id"), me, "only one's own profile");
    if (body.username && [...cloud.profiles.values()].some((p) => p.username === body.username && p.id !== me)) {
      return respond(409, { code: "23505", message: 'duplicate key value violates unique constraint "profiles_username_key"' });
    }
    const p = cloud.profiles.get(me)!;
    const wasPrivate = p.private;
    Object.assign(p, body);
    if (wasPrivate && !p.private) {
      for (const r of cloud.requests.filter((x) => x.target_id === me)) cloud.follows.push({ follower_id: r.requester_id, followee_id: me, created_at: r.created_at });
      cloud.requests = cloud.requests.filter((x) => x.target_id !== me);
    }
    return respond(204);
  }
  if (path === "/rest/v1/profile_details") {
    const id = eq(url, "user_id") || String(body.user_id);
    if (method === "GET") {
      const owner = cloud.profiles.get(id);
      const canSee = id === me || (owner && (!owner.private || cloud.follows.some((f) => f.follower_id === me && f.followee_id === id)));
      return respond(200, canSee && cloud.bios.has(id) ? [{ bio: cloud.bios.get(id) }] : []);
    }
    assert.equal(id, me, "only one's own bio");
    if (method === "PATCH") {
      if (!cloud.bios.has(me)) return respond(200, []);
      cloud.bios.set(me, String(body.bio));
      return respond(200, [{ user_id: me }]);
    }
    cloud.bios.set(me, String(body.bio));
    return respond(201);
  }
  if (path === "/rest/v1/rpc/follow_counts") {
    const id = String(body.p_user);
    return respond(200, [{ followers: cloud.follows.filter((f) => f.followee_id === id).length, following: cloud.follows.filter((f) => f.follower_id === id).length }]);
  }

  const embed = (url.searchParams.get("select") ?? "").includes("p:profiles");
  if (path === "/rest/v1/follows") {
    if (method === "GET" && embed) {
      const followers = url.searchParams.has("followee_id");
      const id = followers ? eq(url, "followee_id") : eq(url, "follower_id");
      const rows = cloud.follows.filter((f) => (followers ? f.followee_id : f.follower_id) === id);
      return respond(200, rows.map((f) => ({ created_at: f.created_at, p: pick(cloud.profiles.get(followers ? f.follower_id : f.followee_id)) })));
    }
    if (method === "GET") return respond(200, cloud.follows.filter((f) => f.follower_id === me || f.followee_id === me));
    if (method === "POST") {
      const target = cloud.profiles.get(String(body.followee_id));
      const asking = body.follower_id === me && target && !target.private;
      const accepting = body.followee_id === me && cloud.requests.some((r) => r.requester_id === body.follower_id && r.target_id === me);
      if (!asking && !accepting) return denied();
      if (!cloud.follows.some((f) => f.follower_id === body.follower_id && f.followee_id === body.followee_id)) {
        cloud.follows.push({ follower_id: String(body.follower_id), followee_id: String(body.followee_id), created_at: new Date().toISOString() });
      }
      cloud.requests = cloud.requests.filter((r) => !(r.requester_id === body.follower_id && r.target_id === body.followee_id));
      return respond(201);
    }
    const [a, b] = [eq(url, "follower_id"), eq(url, "followee_id")];
    if (a !== me && b !== me) return respond(200, []);
    const gone = cloud.follows.filter((f) => f.follower_id === a && f.followee_id === b);
    cloud.follows = cloud.follows.filter((f) => !gone.includes(f));
    return rep ? respond(200, gone) : respond(204);
  }
  if (path === "/rest/v1/follow_requests") {
    if (method === "GET" && embed) {
      const rows = cloud.requests.filter((r) => r.target_id === eq(url, "target_id") && r.target_id === me);
      return respond(200, rows.map((r) => ({ created_at: r.created_at, p: pick(cloud.profiles.get(r.requester_id)) })));
    }
    if (method === "GET") return respond(200, cloud.requests.filter((r) => r.requester_id === me || r.target_id === me));
    if (method === "POST") {
      if (body.requester_id !== me || !cloud.profiles.get(String(body.target_id))?.private) return denied();
      cloud.requests.push({ requester_id: me, target_id: String(body.target_id), created_at: new Date().toISOString() });
      return respond(201);
    }
    const [a, b] = [eq(url, "requester_id"), eq(url, "target_id")];
    const gone = cloud.requests.filter((r) => r.requester_id === a && r.target_id === b && (a === me || b === me));
    cloud.requests = cloud.requests.filter((r) => !gone.includes(r));
    return rep ? respond(200, gone) : respond(204);
  }
  if (path === "/rest/v1/blocks") {
    if (method === "GET" && embed) return respond(200, cloud.blocks.filter((b) => b.blocker_id === me).map((b) => ({ created_at: b.created_at, p: pick(cloud.profiles.get(b.blocked_id)) })));
    if (method === "GET") return respond(200, cloud.blocks.filter((b) => b.blocker_id === me));
    if (method === "POST") {
      cloud.blocks.push({ blocker_id: me, blocked_id: String(body.blocked_id), created_at: new Date().toISOString() });
      const x = String(body.blocked_id);
      cloud.follows = cloud.follows.filter((f) => !((f.follower_id === me && f.followee_id === x) || (f.follower_id === x && f.followee_id === me)));
      return respond(201);
    }
    cloud.blocks = cloud.blocks.filter((b) => !(b.blocker_id === me && b.blocked_id === eq(url, "blocked_id")));
    return respond(204);
  }
  if (path === "/rest/v1/linked_accounts") {
    const owner = eq(url, "user_id") || String(body.user_id);
    const provider = eq(url, "provider") || String(body.provider ?? "");
    if (method === "GET") {
      const p = cloud.profiles.get(owner);
      const canSee = owner === me || (p && (!p.private || cloud.follows.some((f) => f.follower_id === me && f.followee_id === owner)));
      const rows = cloud.linked.filter((l) => l.user_id === owner && (owner === me || (l.shown && canSee)) && (url.searchParams.get("shown") !== "eq.true" || l.shown));
      return respond(200, rows.map(({ account_id: _hidden, ...rest }) => rest));
    }
    if (owner !== me) return denied();
    const https = (v: unknown) => v === null || v === undefined || /^https:\/\//.test(String(v));
    if (!https(body.account_url) || !https(body.avatar_url)) return respond(400, { code: "23514", message: "violates check constraint" });
    const mine = cloud.linked.filter((l) => l.user_id === me && l.provider === provider);
    if (method === "DELETE") {
      cloud.linked = cloud.linked.filter((l) => !mine.includes(l));
      return respond(204);
    }
    const taken = (id: unknown) => cloud.linked.some((l) => l.provider === provider && l.account_id === id && l.user_id !== me);
    if (method === "PATCH") {
      if (body.account_id !== undefined && taken(body.account_id)) return respond(409, { code: "23505", message: "duplicate key value violates unique constraint" });
      for (const l of mine) Object.assign(l, body);
      return rep ? respond(200, mine.map((l) => ({ provider: l.provider }))) : respond(204);
    }
    if (mine.length) return respond(409, { code: "23505", message: "duplicate key value violates unique constraint \"linked_accounts_pkey\"" });
    if (taken(body.account_id)) return respond(409, { code: "23505", message: "duplicate key value violates unique constraint \"linked_accounts_provider_account_id_key\"" });
    cloud.linked.push({ user_id: me, provider, account_id: String(body.account_id), account_name: String(body.account_name), account_url: (body.account_url as string) ?? null, avatar_url: (body.avatar_url as string) ?? null, shown: body.shown !== false });
    return respond(201);
  }
  if (path === "/rest/v1/doc_comments" && method === "GET") {
    assert.equal(url.searchParams.get("deleted_at"), "is.null", "deleted comments never come");
    let rows = cloud.comments.filter((c) => !c.deleted_at);
    const author = url.searchParams.get("author_id") ?? "";
    if (author.startsWith("eq.")) rows = rows.filter((c) => c.author_id === author.slice(3));
    if (author.startsWith("neq.")) rows = rows.filter((c) => c.author_id !== author.slice(4));
    const owner = url.searchParams.get("doc.owner_id");
    if (owner) rows = rows.filter((c) => cloud.docs.find((d) => d.id === c.doc_id)?.owner_id === owner.replace(/^eq\./, ""));
    const parent = url.searchParams.get("parent_id");
    if (parent) {
      const ids = parent.replace(/^in\.\(|\)$/g, "").split(",");
      rows = rows.filter((c) => c.parent_id && ids.includes(c.parent_id));
    }
    rows = [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (url.searchParams.get("select") === "id") return respond(200, rows.map((c) => ({ id: c.id })));
    // Row Level Security: the author of someone blocked (either way) doesn't come.
    const blocked = (id: string) => cloud.blocks.some((b) => (b.blocker_id === me && b.blocked_id === id) || (b.blocker_id === id && b.blocked_id === me));
    return respond(
      200,
      rows.map((c) => {
        const d = cloud.docs.find((x) => x.id === c.doc_id);
        return { id: c.id, doc_id: c.doc_id, parent_id: c.parent_id, body: c.body, created_at: c.created_at, author: blocked(c.author_id) ? null : pick(cloud.profiles.get(c.author_id)), doc: d ? { owner_id: d.owner_id, local_id: d.local_id, title: d.title } : null };
      }),
    );
  }
  return respond(404, { message: `no simulado: ${method} ${path}${url.search}` });
}) as typeof fetch;

/** A request from the app's own window (same origin), as the routes receive it (a Buffer body is a file). */
function request(path: string, method = "GET", body?: unknown, type = "application/json"): NextRequest {
  const file = Buffer.isBuffer(body) ? body : null;
  const headers = new Headers(method === "GET" ? {} : { origin: "http://localhost:47100", "content-type": file ? type : "application/json", ...(file ? { "content-length": String(file.length) } : {}) });
  return {
    method,
    headers,
    nextUrl: new URL(`http://localhost:47100${path}`),
    cookies: { get: () => undefined },
    json: async () => body,
    arrayBuffer: async () => (file ? file.buffer.slice(file.byteOffset, file.byteOffset + file.length) : new ArrayBuffer(0)),
  } as unknown as NextRequest;
}

/** A PNG of `n` bytes (its signature, then zeros). */
function png(n: number): Buffer {
  const b = Buffer.alloc(n);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b;
}

type Handler = (req: NextRequest, ctx: never) => Promise<Response> | Response;
async function call<T>(handler: Handler, path: string, method = "GET", body?: unknown, id?: string, type?: string): Promise<{ status: number; data: T }> {
  const res = await handler(request(path, method, body, type), (id ? { params: Promise.resolve({ id }) } : undefined) as never);
  const text = await res.text();
  return { status: res.status, data: (text ? JSON.parse(text) : null) as T };
}

test("a new PC: until the person enters with Google, only the entrance works", async () => {
  const { localUser } = await import("../../src/server/session");
  const { mustSignIn } = await import("../../src/server/cloud/gate");
  const { sessionDTO } = await import("../../src/server/server-user");
  const u = localUser();
  assert.equal(u.email, "local@localhost", "nobody used this PC before");
  assert.equal(mustSignIn(u.id), true);
  const s = sessionDTO(u);
  assert.deepEqual(s.cloud, { required: true, connected: false, email: null });
  const folders = await call<{ error: string }>((await import("../../src/app/api/folders/route")).GET as Handler, "/api/folders");
  assert.equal(folders.status, 401);
  assert.equal(folders.data.error, "signin_required");
  const social = await call<{ required: boolean; connected: boolean }>((await import("../../src/app/api/social/route")).GET as Handler, "/api/social");
  assert.equal(social.status, 200, "the entrance asks the server whether it's done");
  assert.equal(social.data.required, true);
  assert.equal(social.data.connected, false);
});

test("entering: the PC becomes the Google account's, and the session stays (closing the app, restarting, without internet)", async () => {
  const { localUser } = await import("../../src/server/session");
  const { mustSignIn } = await import("../../src/server/cloud/gate");
  const { socialStartUrl, finishSocialLogin, socialStatus, cloudSession } = await import("../../src/server/cloud/session");
  const { sessionDTO } = await import("../../src/server/server-user");
  const { usernameOf } = await import("../../src/server/social");
  const { db } = await import("../../src/server/db");
  const u = localUser();
  const start = new URL(socialStartUrl(u, "/"));
  cloud.codes.set("c1", {
    challenge: start.searchParams.get("code_challenge")!,
    user: { id: ME, email: "Yo@Gmail.com", user_metadata: { avatar_url: "https://lh3.googleusercontent.com/a/yo" }, app_metadata: { provider: "google", providers: ["google"] } },
  });
  const state = new URL(start.searchParams.get("redirect_to")!).searchParams.get("state")!;
  assert.equal(await finishSocialLogin(u, new URLSearchParams({ state, code: "c1" })), "/");

  const me = localUser();
  assert.equal(me.id, u.id, "the same account: its documents stay");
  assert.equal(me.email, "yo@gmail.com", "now with the Google account's email");
  assert.equal(mustSignIn(me.id), false);
  const s = sessionDTO(me);
  assert.equal(s.account, true);
  assert.deepEqual(s.cloud, { required: true, connected: true, email: "yo@gmail.com" });
  assert.equal(s.profileSetup, false, "then it asks for the name and @username once");
  assert.equal(cloud.profiles.get(ME)?.username, usernameOf(me), "the @username here is the cloud's");

  // Nothing of it lives in memory: the PC's database keeps it, so closing the app or restarting changes nothing.
  assert.ok(db().prepare("SELECT 1 FROM connections WHERE user_id = ? AND provider = 'miiseik'").get(me.id));
  // Expired token and no internet: the session is kept (it renews when there's internet again).
  db().prepare("UPDATE connections SET access_expires_at = 1 WHERE provider = 'miiseik'").run();
  cloud.offline = true;
  await assert.rejects(cloudSession(me), /conexión a internet/);
  cloud.offline = false;
  assert.equal(socialStatus(me).error, null, "not marked as expired");
  assert.equal(mustSignIn(me.id), false, "and the app still opens");
  assert.deepEqual(await cloudSession(me), { token: `a-${ME}-2`, uid: ME });
});

test("the profile chosen the first time goes to the cloud; a @username taken there is refused", async () => {
  const { PATCH } = await import("../../src/app/api/profile/route");
  const { localUser } = await import("../../src/server/session");
  const { usernameOf } = await import("../../src/server/social");
  const { sessionDTO } = await import("../../src/server/server-user");
  const before = usernameOf(localUser());
  const taken = await call<{ message: string }>(PATCH as Handler, "/api/profile", "PATCH", { name: "Yo Mismo", username: "bea.ruiz", setup: true });
  assert.equal(taken.status, 409);
  assert.match(taken.data.message, /ya lo usa otra cuenta/);
  assert.equal(usernameOf(localUser()), before, "nothing changed here");
  assert.equal(sessionDTO(localUser()).profileSetup, false);

  const ok = await call<{ username: string }>(PATCH as Handler, "/api/profile", "PATCH", { name: "Yo Mismo", username: "yo.mismo", setup: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.username, "yo.mismo");
  assert.equal(cloud.profiles.get(ME)?.username, "yo.mismo");
  assert.equal(cloud.profiles.get(ME)?.display_name, "Yo Mismo");
  assert.equal(sessionDTO(localUser()).profileSetup, true);
  await call(PATCH as Handler, "/api/profile", "PATCH", { bio: "Escribo apuntes." });
  assert.equal(cloud.bios.get(ME), "Escribo apuntes.");
});

test("finding friends: everyone with Miiseik, by name or @username, from any PC", async () => {
  const { GET } = await import("../../src/app/api/people/route");
  type P = { id: string; username: string; displayName: string; avatarUrl: string | null; isMe: boolean; iFollow: boolean; private: boolean };
  const bea = await call<P[]>(GET as Handler, "/api/people?q=beatriz");
  assert.deepEqual(bea.data, [{ id: BEA, username: "bea.ruiz", displayName: "Beatriz Ruiz", avatarUrl: "https://lh3.googleusercontent.com/a/bea", isMe: false, iFollow: false, private: false, requested: false }]);
  assert.equal((await call<P[]>(GET as Handler, "/api/people?q=%40bea.ruiz")).data[0]?.id, BEA, "by @username, dot included");
  const carla = (await call<P[]>(GET as Handler, "/api/people?q=car")).data;
  assert.equal(carla[0]?.id, CAR);
  assert.equal(carla[0]?.private, true);
  assert.equal(carla[0]?.avatarUrl, null, "only Google's photos load in the app");
  assert.equal((await call<P[]>(GET as Handler, "/api/people?q=yo%20mis")).data[0]?.isMe, true);
  assert.deepEqual((await call<P[]>(GET as Handler, "/api/people?q=%28%29%2C")).data, [], "nothing to search");
});

test("following: a public profile at once, a private one asks; requests to follow you are answered here", async () => {
  type Profile = { id: string; iFollow: boolean; requested: boolean; canSee: boolean; bio: string; followers: number; following: number; pendingRequests: number };
  const follow = await import("../../src/app/api/people/[id]/follow/route");
  const person = await import("../../src/app/api/people/[id]/route");
  const b = await call<Profile>(follow.POST as Handler, `/api/people/${BEA}/follow`, "POST", undefined, BEA);
  assert.equal(b.status, 200);
  assert.equal(b.data.iFollow, true);
  assert.equal(b.data.followers, 1);

  const c = await call<Profile>(follow.POST as Handler, `/api/people/${CAR}/follow`, "POST", undefined, CAR);
  assert.equal(c.data.iFollow, false);
  assert.equal(c.data.requested, true, "a private profile: a request");
  assert.equal(c.data.canSee, false);
  assert.equal(c.data.bio, "");
  // Carla accepts (from her PC).
  cloud.requests = cloud.requests.filter((r) => r.requester_id !== ME);
  cloud.follows.push({ follower_id: ME, followee_id: CAR, created_at: new Date().toISOString() });
  const seen = await call<Profile>(person.GET as Handler, `/api/people/${CAR}`, "GET", undefined, CAR);
  assert.equal(seen.data.canSee, true);
  assert.equal(seen.data.bio, "Solo para quienes me siguen");

  // My profile turns private; Beatriz asks to follow it (she already did? no: she doesn't follow me yet).
  const { PATCH } = await import("../../src/app/api/profile/route");
  await call(PATCH as Handler, "/api/profile", "PATCH", { private: true });
  assert.equal(cloud.profiles.get(ME)?.private, true);
  cloud.requests.push({ requester_id: BEA, target_id: ME, created_at: new Date().toISOString() });
  const requests = await import("../../src/app/api/follow-requests/route");
  const list = await call<{ id: string }[]>(requests.GET as Handler, "/api/follow-requests");
  assert.deepEqual(list.data.map((p) => p.id), [BEA]);
  const { localUser } = await import("../../src/server/session");
  const own = await call<Profile>(person.GET as Handler, `/api/people/${localUser().id}`, "GET", undefined, localUser().id);
  assert.equal(own.data.pendingRequests, 1);
  assert.equal(own.data.following, 2, "my own profile counts from the cloud");
  const answer = await import("../../src/app/api/follow-requests/[id]/route");
  const after = await call<unknown[]>(answer.POST as Handler, `/api/follow-requests/${BEA}`, "POST", undefined, BEA);
  assert.deepEqual(after.data, []);
  assert.ok(cloud.follows.some((f) => f.follower_id === BEA && f.followee_id === ME), "accepted");
  const followers = await import("../../src/app/api/people/[id]/followers/route");
  const mine = await call<{ id: string }[]>(followers.GET as Handler, `/api/people/${localUser().id}/followers`, "GET", undefined, localUser().id);
  assert.deepEqual(mine.data.map((p) => p.id), [BEA]);
});

test("photo, banner and background go to the cloud and others see them from any PC, downloaded once", async () => {
  const banner = await import("../../src/app/api/profile/banner/route");
  const mine = await call<{ bannerUrl: string | null }>(banner.PUT as Handler, "/api/profile/banner", "PUT", png(2000), undefined, "image/png");
  assert.equal(mine.status, 200);
  const key = keyOf(cloud.profiles.get(ME))?.banner_key ?? "";
  assert.match(key, new RegExp(`^${ME}/perfil/banner-[0-9a-f]{32}\\.png$`), "named after its content");
  assert.ok(cloud.files.has(key));
  await call(banner.PATCH as Handler, "/api/profile/banner", "PATCH", { color: "#EA580C" });
  assert.equal((cloud.profiles.get(ME) as unknown as { banner_color: string }).banner_color, "#ea580c");

  // Over 5 MB: refused here, with the reason; the one before stays.
  const heavy = await call<{ message: string }>(banner.PUT as Handler, "/api/profile/banner", "PUT", png(5 * 1024 * 1024 + 1), undefined, "image/png");
  assert.equal(heavy.status, 413);
  assert.match(heavy.data.message, /La imagen del banner pesa 5,0 MB y lo que se muestra en tu perfil puede pesar hasta 5,0 MB/);
  assert.equal(keyOf(cloud.profiles.get(ME))?.banner_key, key);

  // Removing it removes it there too.
  await call(banner.DELETE as Handler, "/api/profile/banner", "DELETE");
  assert.equal(keyOf(cloud.profiles.get(ME))?.banner_key, null);
  assert.equal(cloud.files.has(key), false);

  // Beatriz's photo and background, seen from this PC.
  const face = Buffer.from("foto-de-bea");
  const wall = Buffer.from("fondo-de-bea");
  const faceKey = `${BEA}/perfil/avatar-${sha(face)}.webp`;
  const wallKey = `${BEA}/perfil/background-${sha(wall)}.gif`;
  cloud.files.set(faceKey, { bytes: face, type: "image/webp" });
  cloud.files.set(wallKey, { bytes: wall, type: "image/gif" });
  Object.assign(cloud.profiles.get(BEA)!, { avatar_key: faceKey, background_key: wallKey });
  const person = await import("../../src/app/api/people/[id]/route");
  const bea = await call<{ avatarUrl: string; backgroundUrl: string; bannerUrl: string | null }>(person.GET as Handler, `/api/people/${BEA}`, "GET", undefined, BEA);
  assert.equal(bea.data.avatarUrl, `/api/people/${BEA}/avatar?f=avatar-${sha(face)}.webp`, "her own photo instead of Google's");
  assert.equal(bea.data.backgroundUrl, `/api/people/${BEA}/background?f=background-${sha(wall)}.gif`);
  assert.equal(bea.data.bannerUrl, null);
  const people = await import("../../src/app/api/people/route");
  assert.equal((await call<{ avatarUrl: string }[]>(people.GET as Handler, "/api/people?q=beatriz")).data[0].avatarUrl, bea.data.avatarUrl, "in the search too");

  const route = await import("../../src/app/api/people/[id]/background/route");
  const fetchImage = async () => {
    const res = await (route.GET as Handler)(request(bea.data.backgroundUrl), { params: Promise.resolve({ id: BEA }) } as never);
    return { status: res.status, type: res.headers.get("content-type"), cache: res.headers.get("cache-control"), bytes: Buffer.from(await res.arrayBuffer()) };
  };
  const before = cloud.fileGets;
  const first = await fetchImage();
  assert.equal(first.status, 200);
  assert.equal(first.type, "image/gif");
  assert.match(first.cache ?? "", /immutable/);
  assert.deepEqual(first.bytes, wall);
  const again = await fetchImage();
  assert.deepEqual(again.bytes, wall);
  assert.equal(cloud.fileGets, before + 1, "the second time it comes from this PC's copy");
});

test("covers shown on the profile weigh up to 5 MB; on the PC, any size", async () => {
  const { localUser } = await import("../../src/server/session");
  const ws = await import("../../src/server/workspace");
  const people = await import("../../src/server/people");
  const me = localUser();
  const folder = await ws.createFolder(me, "Cuentos");
  const doc = await ws.createBlankDocument(me, folder.id, "Uno");
  await ws.setCover(me, "document", doc.id, png(6 * 1024 * 1024), "image/png");
  await assert.rejects(people.setShowcase(me, [doc.id]), /La portada de «Uno» pesa 6,0 MB/);
  await assert.rejects(people.setShelfFolders(me, [folder.id]), /La portada de «Uno» \(en «Cuentos»\) pesa 6,0 MB/);
  await ws.setCover(me, "document", doc.id, png(1000), "image/png");
  assert.equal((await people.setShowcase(me, [doc.id])).length, 1, "lighter: it goes in");
  assert.throws(() => people.checkShownCover(me, "document", doc.id, 6 * 1024 * 1024), /sacá el documento de tu perfil/);
  assert.doesNotThrow(() => people.checkShownCover(me, "folder", folder.id, 6 * 1024 * 1024), "a folder not shown takes any cover");
});

test("Steam and Discord: on the profile for everyone, hidden or removed from here; what others write is checked", async () => {
  const { localUser } = await import("../../src/server/session");
  const store = await import("../../src/server/connections/store");
  const show = await import("../../src/app/api/connections/[id]/profile/route");
  const unlink = await import("../../src/app/api/connections/[id]/route");
  const me = localUser();
  const mine = () => cloud.linked.filter((l) => l.user_id === ME);

  store.saveConnection(me.id, "steam", {
    accountId: "76561198000000001",
    accountName: "slim",
    accountUrl: "https://steamcommunity.com/id/slim/",
    avatarUrl: "https://avatars.steamstatic.com/abc_full.jpg",
    scope: "openid",
  });
  await call(show.PUT as Handler, "/api/connections/steam/profile", "PUT", { show: true }, "steam");
  assert.deepEqual(
    mine().map((l) => [l.provider, l.account_id, l.account_name, l.account_url, l.avatar_url, l.shown]),
    [["steam", "76561198000000001", "slim", "https://steamcommunity.com/id/slim/", "https://avatars.steamstatic.com/abc_full.jpg", true]],
  );

  // Hidden: it stays linked but others don't see it; shown again, they do.
  await call(show.PUT as Handler, "/api/connections/steam/profile", "PUT", { show: false }, "steam");
  assert.equal(mine()[0].shown, false);
  await call(show.PUT as Handler, "/api/connections/steam/profile", "PUT", { show: true }, "steam");
  assert.equal(mine()[0].shown, true);

  // Linked before 0.4.6 (never went up): the next sync takes it.
  const { syncCloudProfile } = await import("../../src/server/cloud/people");
  const { setPreference } = await import("../../src/server/workspace");
  cloud.linked = [];
  setPreference(me, "cloud.linked", "0");
  await syncCloudProfile(me);
  assert.equal(mine().length, 1);

  // Unlinked here: gone there too.
  await call(unlink.DELETE as Handler, "/api/connections/steam", "DELETE", undefined, "steam");
  assert.equal(mine().length, 0);

  // An account that another profile already has: this one doesn't show it, and nothing breaks.
  cloud.linked.push({ user_id: CAR, provider: "discord", account_id: "999", account_name: "carla", account_url: "https://discord.com/users/999", avatar_url: null, shown: true });
  store.saveConnection(me.id, "discord", { accountId: "999", accountName: "otra", accountUrl: "https://discord.com/users/999", avatarUrl: null, scope: "identify" });
  const ok = await call(show.PUT as Handler, "/api/connections/discord/profile", "PUT", { show: true }, "discord");
  assert.equal(ok.status, 200);
  assert.equal(mine().length, 0);
  store.deleteConnection(me.id, "discord");

  // Beatriz's, from her PC: seen here, with links only to Steam or Discord and photos from their sites.
  cloud.linked.push(
    { user_id: BEA, provider: "steam", account_id: "7656", account_name: "bea", account_url: "https://steamcommunity.com/profiles/7656", avatar_url: "https://avatars.akamai.steamstatic.com/b.jpg", shown: true },
    { user_id: BEA, provider: "discord", account_id: "42", account_name: "bea\u0007", account_url: "https://evil.example/x", avatar_url: "https://evil.example/b.png", shown: true },
  );
  const person = await import("../../src/app/api/people/[id]/route");
  const bea = await call<{ connections: unknown[] }>(person.GET as Handler, `/api/people/${BEA}`, "GET", undefined, BEA);
  assert.deepEqual(bea.data.connections, [
    { id: "steam", name: "bea", url: "https://steamcommunity.com/profiles/7656", avatarUrl: "https://avatars.akamai.steamstatic.com/b.jpg" },
    { id: "discord", name: "bea", url: null, avatarUrl: null },
  ]);
  cloud.linked.find((l) => l.user_id === BEA && l.provider === "discord")!.shown = false;
  const hidden = await call<{ connections: { id: string }[] }>(person.GET as Handler, `/api/people/${BEA}`, "GET", undefined, BEA);
  assert.deepEqual(hidden.data.connections.map((c) => c.id), ["steam"], "the one she hid doesn't show");

  // Carla is private and not followed: nothing of hers.
  const carla = await call<{ connections: unknown[]; canSee: boolean }>(person.GET as Handler, `/api/people/${CAR}`, "GET", undefined, CAR);
  if (!carla.data.canSee) assert.deepEqual(carla.data.connections, []);
});

test("inbox: new followers, requests, comments on what you show and answers to your comments; seen on this PC", async () => {
  type Inbox = { available: boolean; unread: number; seenAt: number; items: { id: string; kind: string; at: number; href: string; docTitle?: string; text?: string; person: { id: string; name: string } }[] };
  const { localUser } = await import("../../src/server/session");
  const inbox = await import("../../src/app/api/inbox/route");
  const seen = await import("../../src/app/api/inbox/seen/route");
  const later = (s: number) => new Date(Date.now() + s * 1000).toISOString();
  const first = await call<Inbox>(inbox.GET as Handler, "/api/inbox");
  assert.equal(first.status, 200);
  assert.equal(first.data.available, true);
  assert.deepEqual(first.data.items.map((i) => [i.kind, i.person.id]), [["follow", BEA]], "Beatriz started following (her request was accepted before)");
  assert.equal(first.data.items[0].href, `/perfil/${BEA}`);
  assert.equal(first.data.unread, 1);

  const D1 = "d1111111-1111-4111-8111-111111111111";
  const D2 = "d2222222-2222-4222-8222-222222222222";
  const [C1, C2, C3, C4, C5] = ["c1", "c2", "c3", "c4", "c5"].map((x) => `${x}000000-0000-4000-8000-000000000000`);
  cloud.requests.push({ requester_id: CAR, target_id: ME, created_at: later(10) });
  cloud.docs.push({ id: D1, owner_id: ME, local_id: "doc-local-1", title: "Mi reseña" }, { id: D2, owner_id: BEA, local_id: "otro", title: "Lo de Bea" });
  cloud.comments.push(
    { id: C1, doc_id: D1, author_id: BEA, parent_id: null, body: "Muy\n  bueno", created_at: later(20), deleted_at: null },
    { id: C2, doc_id: D2, author_id: ME, parent_id: null, body: "mío", created_at: later(30), deleted_at: null },
    { id: C3, doc_id: D2, author_id: CAR, parent_id: C2, body: "te respondo", created_at: later(40), deleted_at: null },
    { id: C4, doc_id: D1, author_id: BEA, parent_id: null, body: "lo borró", created_at: later(50), deleted_at: later(51) },
    { id: C5, doc_id: D1, author_id: ME, parent_id: null, body: "en el mío, yo", created_at: later(60), deleted_at: null },
  );
  const all = await call<Inbox>(inbox.GET as Handler, "/api/inbox");
  assert.deepEqual(all.data.items.map((i) => [i.kind, i.person.id]), [["reply", CAR], ["comment", BEA], ["request", CAR], ["follow", BEA]], "newest first; your own and deleted comments don't show");
  const [reply, comment] = all.data.items;
  assert.equal(reply.href, `/perfil/${BEA}/leer/${D2}`, "someone else's document: cloud ids");
  assert.equal(reply.docTitle, "Lo de Bea");
  assert.equal(comment.href, `/perfil/${localUser().id}/leer/doc-local-1`, "yours: its id on this PC");
  assert.equal(comment.text, "Muy bueno", "on one line");
  assert.equal(all.data.unread, 4);

  const newest = Math.max(...all.data.items.map((i) => i.at));
  const marked = await call<{ seenAt: number }>(seen.POST as Handler, "/api/inbox/seen", "POST", { upTo: newest });
  assert.equal(marked.data.seenAt, newest);
  assert.equal((await call<Inbox>(inbox.GET as Handler, "/api/inbox")).data.unread, 0);
  // Seen can't go back in time.
  await call(seen.POST as Handler, "/api/inbox/seen", "POST", { upTo: 5 });
  assert.equal((await call<Inbox>(inbox.GET as Handler, "/api/inbox")).data.seenAt, newest);

  // A new answer: one new. Someone blocked: the database hides them, so they don't show.
  cloud.comments.push({ id: "c6000000-0000-4000-8000-000000000000", doc_id: D1, author_id: BEA, parent_id: C5, body: "¡gracias!", created_at: later(70), deleted_at: null });
  const one = await call<Inbox>(inbox.GET as Handler, "/api/inbox");
  assert.equal(one.data.unread, 1);
  assert.equal(one.data.items[0].kind, "reply", "an answer on your own document says so");
  cloud.blocks.push({ blocker_id: ME, blocked_id: CAR, created_at: later(80) });
  const noCarla = await call<Inbox>(inbox.GET as Handler, "/api/inbox");
  assert.ok(!noCarla.data.items.some((i) => i.kind !== "request" && i.person.id === CAR), "her comments are gone");
  cloud.blocks = cloud.blocks.filter((b) => b.blocked_id !== CAR);

  // Without internet: «try later», not an error in the log.
  cloud.offline = true;
  const off = await call<{ error: string }>(inbox.GET as Handler, "/api/inbox");
  cloud.offline = false;
  assert.equal(off.status, 503);
  assert.equal(off.data.error, "cloud_unreachable");
  cloud.requests = cloud.requests.filter((r) => r.requester_id !== CAR);
});

test("closing the session: the entrance again (the documents stay on the PC)", async () => {
  const { localUser } = await import("../../src/server/session");
  const { mustSignIn } = await import("../../src/server/cloud/gate");
  const social = await import("../../src/app/api/social/route");
  const r = await call<{ connected: boolean; required: boolean }>(social.DELETE as Handler, "/api/social", "DELETE");
  assert.equal(r.data.connected, false);
  assert.equal(r.data.required, true);
  assert.equal(mustSignIn(localUser().id), true);
  assert.equal(localUser().email, "yo@gmail.com", "still this person's PC");
});
