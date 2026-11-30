/**
 * Online mode in a real browser: someone chooses «Esta PC», their documents are answered by the
 * service worker from their browser's folder (the private one here: the system's folder dialog
 * can't be automated), the server never gets them, and what they show on their profile reaches
 * others, updated when they save.
 *
 * Needs the app in online mode with the fake Google (like tests/start-accounts-env.sh, with
 * STORAGE_MODE=online OPEN_SIGNUP=1) and Chrome or Edge:
 *   BASE_URL=http://localhost:3400 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/device-online.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3400";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = new URL(BASE).origin;
const SHOTS = process.env.SHOTS_DIR;

async function shot(name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

let browser: Browser;
let ctx: BrowserContext;
let page: Page;
const jars: Record<string, string> = {};
const ids: Record<string, string> = {};
let shownFolder = "";
let hiddenFolder = "";
let story = "";
let diary = "";

async function login(name: string): Promise<string> {
  const start = await fetch(`${BASE}/api/auth/google/start?kind=login`, { redirect: "manual" });
  const auth = new URL(start.headers.get("location")!);
  const cb = await fetch(`${BASE}/api/auth/google/callback?state=${auth.searchParams.get("state")}&code=login.${name}.${auth.searchParams.get("nonce")}`, { redirect: "manual" });
  const token = /ws_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "")?.[1];
  assert.ok(token, `${name} signed in`);
  return token!;
}

async function api<T = any>(who: string, p: string, init: RequestInit & { json?: unknown } = {}): Promise<{ status: number; body: T }> {
  const headers = new Headers(init.headers);
  headers.set("Origin", ORIGIN);
  headers.set("Cookie", `ws_session=${jars[who]}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(BASE + p, { ...init, headers, body });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    /* not JSON */
  }
  return { status: res.status, body: parsed as T };
}

/** A request made by the page (through its service worker). */
function inPage<T = any>(p: string, init: { method?: string; json?: unknown; text?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: T; fromWorker: boolean }> {
  return page.evaluate(
    async ({ p, init }) => {
      const headers: Record<string, string> = { ...(init.headers ?? {}) };
      let body: string | undefined = init.text;
      if (init.json !== undefined) {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(init.json);
      }
      const res = await fetch(p, { method: init.method ?? "GET", headers, body, credentials: "same-origin" });
      const text = await res.text();
      let parsed: unknown = text;
      try {
        parsed = text ? JSON.parse(text) : undefined;
      } catch {
        /* not JSON */
      }
      return { status: res.status, body: parsed as any, fromWorker: !!navigator.serviceWorker.controller };
    },
    { p, init },
  );
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  for (const who of ["ana", "bruno"]) {
    jars[who] = await login(who);
    ids[who] = (await api(who, "/api/account")).body.id;
  }
  ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "es-AR" });
  await ctx.addCookies([{ name: "ws_session", value: jars.ana, domain: "localhost", path: "/" }]);
  page = await ctx.newPage();
});

after(async () => {
  await browser?.close();
});

test("a new account chooses where its documents go before anything else", async () => {
  await page.goto(`${BASE}/`);
  await page.getByRole("heading", { name: "¿Dónde guardamos tus documentos?" }).waitFor();
  await shot("elegir");
  // The server keeps no library for it until it chooses.
  assert.equal((await api("ana", "/api/folders")).status, 409);
  await page.getByRole("button", { name: /Esta PC/ }).click();
  await page.getByRole("heading", { name: "Elegí la carpeta de tus documentos" }).waitFor();
  await shot("carpeta");
  assert.equal((await api("ana", "/api/storage-choice")).body.where, "device");
  await page.getByRole("button", { name: "Guardar dentro de este navegador" }).click();
  await page.locator(".sidebar").waitFor();
  await page.getByText("Tus documentos se guardan en esta PC.").waitFor();
  assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true, "the service worker answers this page");
});

test("folders and documents live in the browser; the server never receives them", async () => {
  let r = await inPage("/api/folders", { method: "POST", json: { name: "Cuentos" } });
  assert.equal(r.status, 201);
  shownFolder = r.body.id;
  hiddenFolder = (await inPage("/api/folders", { method: "POST", json: { name: "Privado" } })).body.id;
  r = await inPage(`/api/folders/${shownFolder}/upload`, { method: "POST", text: "Había una vez un faro.", headers: { "X-File-Name": encodeURIComponent("El faro.txt") } });
  assert.equal(r.status, 201);
  story = r.body.id;
  diary = (await inPage(`/api/folders/${hiddenFolder}/upload`, { method: "POST", text: "Querido diario…", headers: { "X-File-Name": "diario.txt" } })).body.id;
  r = await inPage(`/api/folders/${shownFolder}/documents`, { method: "POST", json: { title: "Borrador" } });
  assert.equal(r.status, 201);
  assert.equal(r.body.fileName, "Borrador.docx");

  // Straight to the server (not through this browser): nothing there.
  const direct = await api("ana", "/api/folders");
  assert.equal(direct.status, 409);
  assert.equal(direct.body.error, "device_storage");
  const published = (await api("ana", "/api/publish")).body;
  assert.deepEqual([published.folders.length, published.documents.length], [0, 0], "nothing shown, nothing copied");

  // The pages show them as always.
  await page.goto(`${BASE}/carpeta/${shownFolder}`);
  await page.getByText("El faro.txt").first().waitFor();
  await page.getByText("Borrador.docx").first().waitFor();
  await page.locator(".sidebar").getByText("Privado").waitFor();
  await shot("carpeta-abierta");
});

test("saving keeps the version rule, and the editor opens the document from the browser", async () => {
  let r = await inPage(`/api/documents/${story}/content?baseVersion=1&session=prueba-e2e`, { method: "PUT", text: "Había una vez un faro en la costa." });
  assert.equal(r.status, 200);
  assert.equal(r.body.contentVersion, 2);
  r = await inPage(`/api/documents/${story}/content?baseVersion=1`, { method: "PUT", text: "viejo" });
  assert.equal(r.status, 409);
  assert.equal(r.body.error, "conflict");
  r = await inPage(`/api/documents/${story}/content`);
  assert.equal(r.body, "Había una vez un faro en la costa.");

  // The editor page asks for the document (and marks it open) through the worker.
  const content = page.waitForResponse((res) => res.url().includes(`/api/documents/${story}/content`) && res.request().method() === "GET", { timeout: 60_000 });
  await page.goto(`${BASE}/documento/${story}`);
  const res = await content;
  assert.equal(res.fromServiceWorker(), true, "answered by the service worker");
  assert.equal(res.headers()["x-content-version"], "2");
  await shot("editor");
  const recent = await inPage("/api/recent?limit=5");
  assert.equal(recent.body.documents[0].id, story, "opened: first in recents");
});

test("what Ana shows on her profile is copied to the server; others read it, and see her saves", async () => {
  await page.goto(`${BASE}/`);
  await page.locator(".sidebar").waitFor();
  const r = await inPage("/api/profile/folders", { method: "PUT", json: { ids: [shownFolder] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const state = (await api("ana", "/api/publish")).body;
  assert.deepEqual(state.folders.map((f: any) => [f.id, f.onProfile]), [[shownFolder, true]]);
  const copies = state.documents.map((d: any) => d.id).sort();
  assert.ok(copies.includes(story));
  assert.ok(!copies.includes(diary), "the diary (in a folder not shown) stays on her PC");

  const read = async () => (await api("bruno", `/api/people/${ids.ana}/showcase/${story}/content`)).body;
  assert.equal(await read(), "Había una vez un faro en la costa.");

  // She saves: the copy follows a moment later.
  const current = (await inPage(`/api/documents/${story}`)).body.contentVersion;
  await inPage(`/api/documents/${story}/content?baseVersion=${current}`, { method: "PUT", text: "Había una vez un faro en la costa, y una tormenta." });
  let text = "";
  for (let i = 0; i < 20 && !text.includes("tormenta"); i++) {
    await new Promise((res) => setTimeout(res, 500));
    text = await read();
  }
  assert.equal(text, "Había una vez un faro en la costa, y una tormenta.");

  // She stops showing the folder: withdrawn.
  await inPage("/api/profile/folders", { method: "PUT", json: { ids: [] } });
  let gone = false;
  for (let i = 0; i < 20 && !gone; i++) {
    await new Promise((res) => setTimeout(res, 500));
    gone = (await api("ana", "/api/publish")).body.documents.length === 0;
  }
  assert.ok(gone, "no copies left on the server");
  assert.equal((await api("bruno", `/api/people/${ids.ana}/showcase/${story}/content`)).status, 404);
});

test("after a reload, and signed out, the browser behaves", async () => {
  await page.reload();
  await page.locator(".sidebar").getByText("Cuentos").waitFor();
  // Signing out: this browser stops answering from Ana's folder.
  await inPage("/api/auth/logout", { method: "POST" });
  const after = await page.evaluate(async () => (await fetch("/api/folders")).status);
  assert.equal(after, 401);
});
