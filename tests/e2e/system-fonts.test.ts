/**
 * The editor gets the fonts of this PC that a document asks for (src/client/editor/systemFonts.ts,
 * /api/fonts). Local mode, on a PC that has one of the fonts below installed (Windows: Calibri, Arial).
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=<Edge o Chrome> node --import tsx --test tests/e2e/system-fonts.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser } from "playwright-core";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { blankDocxBytes } from "../../src/server/docx-template";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = new URL(BASE).origin;
const CANDIDATES = ["Calibri", "Arial", "Times New Roman", "DejaVu Sans", "Liberation Sans"];

let browser: Browser;
let folderId = "";
let family = "";

async function api<T = any>(p: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Origin", ORIGIN);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  const res = await fetch(BASE + p, { ...init, headers, body });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${p} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** A .docx whose one paragraph is set in `font`. */
function docxIn(font: string): Uint8Array {
  const files = unzipSync(blankDocxBytes("fuentes"));
  const run = `<w:p><w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/></w:rPr><w:t>Hola, esto está en ${font}.</w:t></w:r></w:p>`;
  files["word/document.xml"] = strToU8(strFromU8(files["word/document.xml"]!).replace("<w:p/>", run));
  return zipSync(files);
}

async function until(cond: () => Promise<boolean>, ms: number, what: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Tiempo agotado esperando: ${what}`);
}

before(async () => {
  for (const f of CANDIDATES) {
    const r = await api<{ files: unknown[] }>(`/api/fonts?family=${encodeURIComponent(f)}`);
    if (r.files.length) {
      family = f;
      break;
    }
  }
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  folderId = (await api("/api/folders", { method: "POST", json: { name: `Pruebas fuentes ${Date.now()}` } })).id;
});

after(async () => {
  await browser?.close();
  if (folderId) await api(`/api/folders/${folderId}`, { method: "DELETE" }).catch(() => undefined);
});

test("/api/fonts gives an installed family's files, and nothing for one that isn't installed", async (t) => {
  if (!family) return t.skip("ninguna de las fuentes de prueba está instalada en esta PC");
  const r = await api<{ family: string; files: { name: string; data: string }[] }>(`/api/fonts?family=${encodeURIComponent(family)}`);
  assert.equal(r.family, family);
  assert.ok(r.files.length >= 1);
  const head = Buffer.from(r.files[0]!.data, "base64").subarray(0, 4);
  assert.ok(["00010000", "4f54544f", "74746366"].includes(head.toString("hex")), "a TrueType/OpenType file");
  assert.deepEqual((await api(`/api/fonts?family=${encodeURIComponent("Fuente Que No Existe 123")}`)).files, []);
  const bad = await fetch(`${BASE}/api/fonts?family=..%5C..%5Cwin.ini`);
  assert.equal(bad.status, 400);
  const foreign = await fetch(`${BASE}/api/fonts?family=${encodeURIComponent(family)}`, { headers: { "Sec-Fetch-Site": "cross-site" } });
  assert.equal(foreign.status, 403, "another site can't read the PC's fonts");
});

test("the editor installs the PC's font a document asks for", async (t) => {
  if (!family) return t.skip("ninguna de las fuentes de prueba está instalada en esta PC");
  const doc = await api(`/api/folders/${folderId}/upload`, {
    method: "POST",
    headers: { "X-File-Name": encodeURIComponent("fuentes.docx"), "Content-Type": "application/octet-stream" },
    body: Buffer.from(docxIn(family)),
  });
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-AR" })).newPage();
  await page.goto(`${BASE}/documento/${doc.id}`);
  const missing = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { wordcraft?: { execute(c: string, p?: object): Promise<any> } }).wordcraft;
      if (!w) return null;
      const r = await w.execute("font.missing", {}).catch(() => null);
      const list = (r?.missing ?? r?.result?.missing ?? []) as { font: string }[];
      return list.map((m) => m.font);
    });
  const added = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { wordcraft: { execute(c: string, p?: object): Promise<any> } }).wordcraft;
      return JSON.stringify(await w.execute("font.list", {}).catch(() => null));
    });
  const status = () => page.locator("[data-testid=save-status]").innerText().catch(() => "");
  await until(async () => (await missing()) !== null && (await status()).startsWith("Guardado"), 180_000, "documento abierto en WordCraft");
  await until(async () => new RegExp(family, "i").test(await added()), 60_000, `${family} agregada al editor`);
  const still = (await missing()) ?? [];
  assert.ok(!still.some((f) => f.toLowerCase() === family.toLowerCase()), `${family} ya no falta (faltan: ${still.join(", ") || "ninguna"})`);
});

test("a document in WordCraft's default font (Aptos) shows no missing font when this PC or its Office has Aptos", async (t) => {
  const aptos = await api<{ files: unknown[] }>(`/api/fonts?family=Aptos`);
  if (!aptos.files.length) return t.skip("esta PC no tiene Aptos (ni instalada ni en las fuentes de Office)");
  // No font named: WordCraft draws the text in its default, Aptos.
  const files = unzipSync(blankDocxBytes("aptos"));
  files["word/document.xml"] = strToU8(strFromU8(files["word/document.xml"]!).replace("<w:p/>", "<w:p><w:r><w:t>Texto en la fuente de siempre.</w:t></w:r></w:p>"));
  const doc = await api(`/api/folders/${folderId}/upload`, {
    method: "POST",
    headers: { "X-File-Name": encodeURIComponent("aptos.docx"), "Content-Type": "application/octet-stream" },
    body: Buffer.from(zipSync(files)),
  });
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-AR" })).newPage();
  await page.goto(`${BASE}/documento/${doc.id}`);
  const missing = () =>
    page.evaluate(async () => {
      const w = (window as unknown as { wordcraft?: { execute(c: string, p?: object): Promise<any> } }).wordcraft;
      if (!w) return null;
      const r = await w.execute("font.missing", {}).catch(() => null);
      const list = (r?.missing ?? r?.result?.missing ?? []) as { font: string }[];
      return list.map((m) => m.font);
    });
  const status = () => page.locator("[data-testid=save-status]").innerText().catch(() => "");
  await until(async () => (await missing()) !== null && (await status()).startsWith("Guardado"), 180_000, "documento abierto en WordCraft");
  await until(async () => !((await missing()) ?? []).some((f) => /^aptos/i.test(f)), 60_000, "Aptos cargada en el editor");
  if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/editor-aptos.png` });
});
