/**
 * The desktop app with several Google accounts on one PC (Cambiar de cuenta, 2-dic), and what each
 * one shows on the profile reaching other PCs: Favoritos and shown folders, with copies of their
 * documents and covers in R2, and comments in the cloud. Supabase and the files Worker are
 * simulated (fetch), applying the same rules as the database for these requests.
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
delete process.env.MI_ESPACIO_VERSION;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import type { NextRequest } from "next/server";
import type { User } from "../../src/server/session";

const ANA = "11111111-1111-4111-8111-111111111111";
const BRUNO = "22222222-2222-4222-8222-222222222222";

type Row = Record<string, unknown>;
const cloud = {
  profiles: new Map<string, Row>(),
  bios: new Map<string, string>(),
  folders: [] as Row[],
  docs: [] as Row[],
  comments: [] as Row[],
  files: new Map<string, Buffer>(),
  fileGets: 0,
  codes: new Map<string, { challenge: string; user: Row }>(),
};

const respond = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const filterRows = (rows: Row[], url: URL) =>
  rows.filter((r) =>
    [...url.searchParams.entries()].every(([k, v]) => {
      if (["select", "order", "limit", "on_conflict"].includes(k)) return true;
      if (v === "not.is.null") return r[k] !== null && r[k] !== undefined;
      if (v === "is.null") return r[k] === null || r[k] === undefined;
      if (v.startsWith("eq.")) return String(r[k]) === decodeURIComponent(v.slice(3));
      if (v.startsWith("in.(")) return v.slice(4, -1).split(",").includes(String(r[k]));
      throw new Error(`filtro no simulado: ${k}=${v}`);
    }),
  );
const now = () => new Date().toISOString();
/** PostgREST's `order=a,b` (ascending). */
const ordered = (rows: Row[], url: URL) => {
  const by = (url.searchParams.get("order") ?? "").split(",").filter(Boolean).map((c) => c.split(".")[0]);
  return [...rows].sort((x, y) => {
    for (const c of by) {
      const a = x[c] as string | number;
      const b = y[c] as string | number;
      if (a !== b) return a < b ? -1 : 1;
    }
    return 0;
  });
};

/** Insert or update by (owner_id, local_id), as PostgREST's upsert; one statement: the unique Favoritos place is checked at the end. */
function upsert(table: Row[], rows: Row[], me: string): Row[] | Response {
  const out: Row[] = [];
  for (const r of rows) {
    if (r.owner_id !== me) return respond(403, { code: "42501", message: "row-level security" });
    const old = table.find((x) => x.owner_id === r.owner_id && x.local_id === r.local_id);
    if (old) Object.assign(old, r, { updated_at: now() });
    else table.push({ id: crypto.randomUUID(), created_at: now(), ...r });
    out.push(table.find((x) => x.owner_id === r.owner_id && x.local_id === r.local_id)!);
  }
  if (table === cloud.docs) {
    const places = table.filter((d) => d.showcase_position !== null && d.owner_id === me).map((d) => d.showcase_position);
    if (new Set(places).size !== places.length) return respond(409, { code: "23505", message: "duplicate key value violates unique constraint published_docs_owner_id_showcase_position_key" });
    for (const d of out) {
      assert.ok(d.folder_id || d.showcase_position, "in a shown folder or in Favoritos");
      if (d.folder_id) assert.ok(cloud.folders.some((f) => f.id === d.folder_id && f.owner_id === me), "only in one's own folders");
    }
  }
  return out;
}

globalThis.fetch = (async (input: string | URL, init: RequestInit = {}) => {
  const url = new URL(String(input));
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  const me = (headers.authorization ?? "").replace(/^Bearer a-/, "").replace(/-\d+$/, "");
  const method = init.method ?? "GET";
  if (url.origin === "https://archivos.test") {
    const key = decodeURIComponent(url.pathname.replace(/^\/f\//, ""));
    const owner = key.split("/")[0];
    if (!me) return respond(401, { error: "Sesión inválida" });
    if (method === "PUT") {
      if (owner !== me) return respond(403, { error: "Solo el dueño" });
      if (key.includes("/perfil/")) for (const k of [...cloud.files.keys()]) if (k.startsWith(key.slice(0, key.lastIndexOf("-") + 1))) cloud.files.delete(k);
      cloud.files.set(key, Buffer.from(init.body as Uint8Array));
      return respond(201, { key });
    }
    if (method === "DELETE") {
      if (owner !== me) return respond(403, { error: "Solo el dueño" });
      cloud.files.delete(key);
      return new Response(null, { status: 204 });
    }
    const p = cloud.profiles.get(owner);
    const shown =
      [p?.avatar_key, p?.banner_key, p?.background_key].includes(key) ||
      cloud.docs.some((d) => d.owner_id === owner && (d.content_key === key || d.cover_key === key)) ||
      cloud.folders.some((f) => f.owner_id === owner && f.cover_key === key);
    if (!shown || !cloud.files.has(key)) return respond(404, { error: "No disponible" });
    cloud.fileGets++;
    return new Response(new Uint8Array(cloud.files.get(key)!), { status: 200 });
  }
  const body = init.body ? JSON.parse(String(init.body)) : {};
  const path = url.pathname;
  const grant = url.searchParams.get("grant_type");
  if (path === "/auth/v1/token" && grant === "pkce") {
    const c = cloud.codes.get(String(body.auth_code));
    if (!c || crypto.createHash("sha256").update(String(body.code_verifier)).digest("base64url") !== c.challenge) return respond(400, { error: "invalid_grant" });
    return respond(200, { access_token: `a-${c.user.id}-1`, refresh_token: `r-${c.user.id}-1`, expires_in: 3600, user: c.user });
  }
  if (path === "/auth/v1/logout") return new Response(null, { status: 204 });
  if (path === "/rest/v1/app_config") return respond(200, []);
  assert.ok(me, `${method} ${path}: as the person`);
  if (path === "/rest/v1/profiles") {
    if (method === "POST") {
      cloud.profiles.set(body.id, { avatar_url: null, created_at: now(), avatar_key: null, banner_key: null, background_key: null, ...body });
      return respond(201);
    }
    if (method === "PATCH") {
      Object.assign(cloud.profiles.get(me)!, body);
      return respond(204);
    }
    return respond(200, filterRows([...cloud.profiles.values()], url));
  }
  if (path === "/rest/v1/profile_details") {
    if (method === "GET") return respond(200, cloud.bios.has(url.searchParams.get("user_id")!.slice(3)) ? [{ bio: cloud.bios.get(url.searchParams.get("user_id")!.slice(3)) }] : []);
    cloud.bios.set(me, String(body.bio ?? ""));
    return respond(method === "PATCH" ? 200 : 201, method === "PATCH" ? [{ user_id: me }] : undefined);
  }
  if (path === "/rest/v1/rpc/follow_counts") return respond(200, [{ followers: 0, following: 0 }]);
  if (["/rest/v1/follows", "/rest/v1/follow_requests", "/rest/v1/blocks"].includes(path)) return respond(200, []);
  if (path === "/rest/v1/published_folders" || path === "/rest/v1/published_docs") {
    const table = path.endsWith("folders") ? cloud.folders : cloud.docs;
    if (method === "POST") {
      assert.match(url.searchParams.get("on_conflict") ?? "", /owner_id,local_id/);
      const r = upsert(table, body as Row[], me);
      return r instanceof Response ? r : respond(201, r);
    }
    if (method === "DELETE") {
      const gone = filterRows(table, url).filter((r) => r.owner_id === me);
      for (const g of gone) table.splice(table.indexOf(g), 1);
      if (table === cloud.folders) {
        // The database's trigger: their documents leave too, unless they are in Favoritos.
        for (const g of gone) {
          for (const d of cloud.docs.filter((x) => x.folder_id === g.id)) {
            if (d.showcase_position) d.folder_id = null;
            else cloud.docs.splice(cloud.docs.indexOf(d), 1);
          }
        }
      }
      if (table === cloud.docs) cloud.comments = cloud.comments.filter((c) => !gone.some((g) => g.id === c.doc_id));
      return respond(204);
    }
    return respond(200, ordered(filterRows(table, url), url));
  }
  if (path === "/rest/v1/doc_comments") {
    const withAuthor = (c: Row) => {
      const p = cloud.profiles.get(String(c.author_id));
      return { ...c, author: p ? { id: p.id, username: p.username, display_name: p.display_name, avatar_url: p.avatar_url, avatar_key: p.avatar_key } : null };
    };
    if (method === "POST") {
      const doc = cloud.docs.find((d) => d.id === body.doc_id);
      if (body.author_id !== me || !doc) return respond(403, { code: "42501", message: "row-level security" });
      const c = { id: crypto.randomUUID(), created_at: now(), deleted_at: null, ...body };
      cloud.comments.push(c);
      return respond(201, [withAuthor(c)]);
    }
    if (method === "PATCH") {
      const rows = filterRows(cloud.comments, url).filter((c) => c.author_id === me || cloud.docs.find((d) => d.id === c.doc_id)?.owner_id === me);
      for (const c of rows) Object.assign(c, { deleted_at: body.deleted_at, body: "" });
      return respond(200, rows.map(withAuthor));
    }
    return respond(200, filterRows(cloud.comments, url).map(withAuthor));
  }
  return respond(404, { message: `no simulado: ${method} ${path}${url.search}` });
}) as typeof fetch;

function request(path: string, method = "GET", body?: unknown): NextRequest {
  return {
    method,
    headers: new Headers(method === "GET" ? {} : { origin: "http://localhost:47100", "content-type": "application/json" }),
    nextUrl: new URL(`http://localhost:47100${path}`),
    cookies: { get: () => undefined },
    json: async () => body,
  } as unknown as NextRequest;
}

/** Enters with a Google account from the account in use (as the browser's return would). */
async function enterWithGoogle(id: string, email: string, code: string) {
  const { localUser } = await import("../../src/server/session");
  const { socialStartUrl, finishSocialLogin } = await import("../../src/server/cloud/session");
  const u = localUser();
  const start = new URL(socialStartUrl(u, "/"));
  cloud.codes.set(code, {
    challenge: start.searchParams.get("code_challenge")!,
    user: { id, email, user_metadata: { full_name: email.split("@")[0], avatar_url: `https://lh3.googleusercontent.com/a/${code}` }, app_metadata: { provider: "google", providers: ["google"] } },
  });
  const state = new URL(start.searchParams.get("redirect_to")!).searchParams.get("state")!;
  await finishSocialLogin(u, new URLSearchParams({ state, code }));
  return localUser();
}

const png = (n: number, seed = 0) => {
  const b = Buffer.alloc(n, seed);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  return b;
};

let ana: User;
let bruno: User;

test("Cambiar de cuenta: each Google account of the PC has its own documents, and switching asks nothing", async () => {
  const { localUser } = await import("../../src/server/session");
  const { markProfileSetup } = await import("../../src/server/profile");
  const { mustSignIn } = await import("../../src/server/cloud/gate");
  const { listAccounts } = await import("../../src/server/cloud/accounts");
  const { socialLogout } = await import("../../src/server/cloud/session");
  const ws = await import("../../src/server/workspace");
  const route = await import("../../src/app/api/cuentas/route");

  ana = await enterWithGoogle(ANA, "ana@gmail.com", "c-ana");
  assert.equal(ana.email, "ana@gmail.com", "the PC's «Usuario local» became Ana's");
  markProfileSetup(ana);
  await ws.createFolder(ana, "Apuntes de Ana");

  // Another Google account, from «Cambiar de cuenta»: a new account of this PC, empty.
  bruno = await enterWithGoogle(BRUNO, "bruno@gmail.com", "c-bruno");
  assert.notEqual(bruno.id, ana.id);
  assert.equal(bruno.email, "bruno@gmail.com");
  assert.equal(localUser().id, bruno.id, "it is the one in use now");
  markProfileSetup(bruno);
  assert.deepEqual(
    ws.listFolders(bruno, "manual").map((f) => f.name),
    [],
    "Bruno doesn't see Ana's documents",
  );
  await ws.createFolder(bruno, "Cosas de Bruno");
  assert.deepEqual(ws.listFolders(bruno, "manual").map((f) => f.name), ["Cosas de Bruno"], "his own store: nothing of Ana's came in");
  const accounts = listAccounts(bruno);
  assert.deepEqual(
    accounts.map((a) => [a.email, a.current, a.signedIn]),
    [
      ["bruno@gmail.com", true, true],
      ["ana@gmail.com", false, true],
    ],
  );

  // Back to Ana: one click, no Google.
  const res = await route.POST(request("/api/cuentas", "POST", { id: ana.id }), undefined as never);
  assert.equal(res.status, 200);
  assert.equal(localUser().id, ana.id);
  assert.deepEqual(ws.listFolders(ana, "manual").map((f) => f.name), ["Apuntes de Ana"]);

  // Closing Ana's session: the entrance, which lists the accounts of the PC (it works before entering).
  await socialLogout(ana);
  assert.equal(mustSignIn(ana.id), true);
  const list = await route.GET(request("/api/cuentas"), undefined as never);
  assert.equal(list.status, 200);
  // Entering with Bruno's Google goes to Bruno's account, not Ana's documents.
  assert.equal((await enterWithGoogle(BRUNO, "bruno@gmail.com", "c-bruno-2")).id, bruno.id);
  // And Ana's Google, back to Ana's (her account remembers which Google account it was).
  assert.equal((await enterWithGoogle(ANA, "ana@gmail.com", "c-ana-2")).id, ana.id);
  assert.deepEqual(ws.listFolders(ana, "manual").map((f) => f.name), ["Apuntes de Ana"]);
});

test("Favoritos and shown folders reach other PCs: documents, covers and comments", async () => {
  const ws = await import("../../src/server/workspace");
  const people = await import("../../src/server/people");
  const { pushPublished } = await import("../../src/server/cloud/publish");
  const cp = await import("../../src/server/cloud/people");
  const cc = await import("../../src/server/cloud/comments");

  const folder = ws.listFolders(ana, "manual")[0];
  const cuento = await ws.uploadDocument(ana, folder.id, "Cuento.txt", Buffer.from("Había una vez"));
  const poema = await ws.uploadDocument(ana, folder.id, "Poema.md", Buffer.from("# Mar"));
  await ws.setCover(ana, "folder", folder.id, png(2000, 1), "image/png");
  await ws.setCover(ana, "document", cuento.id, png(1500, 2), "image/png");
  await people.setShowcase(ana, [cuento.id, poema.id]);
  await people.setShelfFolders(ana, [folder.id]);
  await pushPublished(ana);
  assert.equal(cloud.folders.length, 1);
  assert.equal(cloud.docs.length, 2);
  assert.equal(cloud.docs.find((d) => d.local_id === cuento.id)?.showcase_position, 1);
  assert.ok(cloud.files.size >= 4, "two documents and two covers in R2");

  // Bruno, from his PC (another account), sees them.
  const profile = await cp.cloudPublicProfile(bruno, ANA);
  assert.deepEqual(profile.showcase.map((s) => s.title), ["Cuento", "Poema"]);
  assert.ok(profile.showcase[0].coverUrl?.includes("?f=d-"));
  const shelf = await cp.cloudShelf(bruno, ANA);
  assert.equal(shelf.folders[0].name, "Apuntes de Ana");
  assert.ok(shelf.folders[0].coverUrl);
  assert.deepEqual(shelf.folders[0].documents.map((d) => d.title).sort(), ["Cuento", "Poema"]);
  const cloudCuento = profile.showcase[0].id;
  const read = await cp.cloudShowcaseContent(bruno, ANA, cloudCuento);
  assert.equal(read.bytes.toString(), "Había una vez");
  const gets = cloud.fileGets;
  await cp.cloudShowcaseContent(bruno, ANA, cloudCuento);
  assert.equal(cloud.fileGets, gets, "downloaded once per PC");
  const coverFile = new URL(`http://x${shelf.folders[0].coverUrl}`).searchParams.get("f");
  assert.equal((await cp.cloudShownCover(bruno, ANA, coverFile)).bytes.length, 2000);

  // Bruno comments; Ana reads it from her own Favorito (local ids) and can delete it.
  const target = cc.cloudCommentsTarget(bruno, ANA, cloudCuento)!;
  const c = await cc.addCloudComment(bruno, target, { body: "¡Qué lindo!" });
  assert.equal(c.mine, true);
  const own = cc.cloudCommentsTarget(ana, ana.id, cuento.id);
  assert.deepEqual(own, { owner: ANA, doc: cloudCuento });
  const seen = await cc.listCloudComments(ana, own!);
  assert.deepEqual(seen.comments.map((x) => [x.body, x.author.name, x.mine, x.canDelete]), [["¡Qué lindo!", cloud.profiles.get(BRUNO)?.display_name, false, true]]);
  await cc.deleteCloudComment(ana, c.id);
  assert.equal((await cc.listCloudComments(bruno, target)).comments.length, 0);

  // Editing the document: a new copy goes up and the old one is removed; nothing else uploads again.
  const oldKey = cloud.docs.find((d) => d.local_id === cuento.id)!.content_key as string;
  const before = new Set(cloud.files.keys());
  await ws.saveContent(ana, cuento.id, Buffer.from("Había una vez un faro"), { baseVersion: cuento.contentVersion });
  await pushPublished(ana);
  const newKey = cloud.docs.find((d) => d.local_id === cuento.id)!.content_key as string;
  assert.notEqual(newKey, oldKey);
  assert.ok(!cloud.files.has(oldKey));
  assert.deepEqual([...cloud.files.keys()].filter((k) => !before.has(k)), [newKey], "covers didn't upload again");
  assert.equal((await cp.cloudShowcaseContent(bruno, ANA, cloudCuento)).bytes.toString(), "Había una vez un faro");

  // Swapping the two Favoritos (in one request) and hiding everything.
  await people.setShowcase(ana, [poema.id, cuento.id]);
  await pushPublished(ana);
  assert.deepEqual((await cp.cloudPublicProfile(bruno, ANA)).showcase.map((s) => s.title), ["Poema", "Cuento"]);
  await people.setShowcase(ana, []);
  await people.setShelfFolders(ana, []);
  await pushPublished(ana);
  assert.equal(cloud.docs.length, 0);
  assert.equal(cloud.folders.length, 0);
  assert.equal([...cloud.files.keys()].filter((k) => !k.includes("/perfil/")).length, 0, "their copies are gone from R2");
});
