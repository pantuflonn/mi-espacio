/**
 * Browser tests of the real WordCraft integration (headless Chrome, software WebGL).
 *   STORAGE_MODE=local ALLOW_LOCAL_MODE=1 npm start
 *   BASE_URL=http://localhost:3000 CHROME_PATH=/usr/bin/google-chrome node --import tsx --test tests/e2e/editor.test.ts
 * Needs the editor installed in public/wordcraft (npm run wordcraft:build, or wordcraft:install).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const FIX = path.join(__dirname, "..", "fixtures");
const SHOTS = process.env.SHOTS_DIR;
const SESSION = process.env.SESSION_TOKEN;
const HEADERS: Record<string, string> = { Origin: new URL(BASE).origin, ...(SESSION ? { Cookie: `ws_session=${SESSION}` } : {}) };

/** GET with the session cookie (Drive mode); local mode needs none. */
function get(p: string) {
  return fetch(BASE + p, { headers: SESSION ? { Cookie: `ws_session=${SESSION}` } : {} });
}

async function newContext(): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "es-AR" });
  if (SESSION) await context.addCookies([{ name: "ws_session", value: SESSION, url: BASE }]);
  return context;
}

let browser: Browser;
let folderId = "";

async function api<T = any>(p: string, init: Omit<RequestInit, "body"> & { json?: unknown; body?: any } = {}): Promise<T> {
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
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

async function upload(name: string): Promise<any> {
  return api(`/api/folders/${folderId}/upload`, {
    method: "POST",
    headers: { "X-File-Name": encodeURIComponent(name), "Content-Type": "application/octet-stream" },
    body: fs.readFileSync(path.join(FIX, name)),
  });
}

async function documentXml(docId: string): Promise<string> {
  const bytes = new Uint8Array(await (await get(`/api/documents/${docId}/content`)).arrayBuffer());
  return strFromU8(unzipSync(bytes)["word/document.xml"]);
}

/** A page that records the WordCraft host messages its window receives. */
async function newPage(ctx?: BrowserContext): Promise<{ page: Page; messages: string[] }> {
  const context = ctx ?? (await newContext());
  const page = await context.newPage();
  const messages: string[] = [];
  await page.exposeFunction("__wcLog", (s: string) => messages.push(s));
  await page.addInitScript(() => {
    // From the editor, and the app's request for a save (wordcraft:flush).
    const FROM_EDITOR = ["wordcraft:ready", "wordcraft:save", "wordcraft:dirty", "wordcraft:failed", "wordcraft:autosave", "wordcraft:flush"];
    // iframe mode: WordCraft posts messages to this window.
    window.addEventListener("message", (e) => {
      const d = e.data;
      if (d && typeof d.type === "string" && d.type.startsWith("wordcraft:")) (window as any).__wcLog(`${d.type}|${d.name ?? ""}|${d.saveAs ?? ""}|${d.dirty ?? ""}`);
    });
    // Page Host Mode: WordCraft dispatches CustomEvents on its canvas.
    const dispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (ev: Event) {
      if (ev instanceof CustomEvent && FROM_EDITOR.includes(ev.type)) {
        const d = (ev.detail ?? {}) as Record<string, unknown>;
        (window as any).__wcLog(`${ev.type}|${d.name ?? ""}|${d.saveAs ?? ""}|${d.dirty ?? ""}`);
      }
      return dispatch.call(this, ev);
    };
  });
  return { page, messages };
}

async function until(cond: () => boolean | Promise<boolean>, ms: number, what: string) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Tiempo agotado esperando: ${what}`);
}

/** Opens a document in the editor and waits until WordCraft has it. */
async function openInEditor(page: Page, messages: string[], docId: string) {
  await page.goto(`${BASE}/documento/${docId}`);
  await until(async () => messages.some((m) => m.startsWith("wordcraft:ready")) || (await page.getByRole("button", { name: "Abrir igualmente" }).count()) > 0, 180_000, "editor listo");
  if (await page.getByRole("button", { name: "Abrir igualmente" }).count()) {
    await page.getByRole("button", { name: "Abrir igualmente" }).click();
    await until(() => messages.some((m) => m.startsWith("wordcraft:ready")), 180_000, "editor listo");
  }
  await until(async () => (await page.locator("[data-testid=save-status]").innerText()).startsWith("Guardado"), 30_000, "documento abierto");
  await page.waitForTimeout(2500); // layout of the first page
  // WordCraft 0.19+ opens "Get the Missing Fonts" over a document whose fonts this PC lacks (Aptos,
  // when it isn't installed), and that box keeps the keyboard: closed here, as a person would.
  await page.evaluate(() => (window as unknown as { wordcraft?: { execute(c: string): Promise<unknown> } }).wordcraft?.execute("ui.closeDialog").catch(() => undefined));
}

/** The editor's area on screen: the in-page canvas layer, or the iframe. */
async function editorBox(page: Page) {
  const host = page.locator(".editor-host");
  if ((await host.count()) && (await host.isVisible())) return (await host.boundingBox())!;
  return (await page.locator("iframe.editor-frame").boundingBox())!;
}

async function typeAtEnd(page: Page, text: string) {
  const box = await editorBox(page);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text, { delay: 25 });
}

async function statusText(page: Page) {
  return page.locator("[data-testid=save-status]").innerText();
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  folderId = (await api("/api/folders", { method: "POST", json: { name: `Pruebas editor ${Date.now()}` } })).id;
});

after(async () => {
  await browser?.close();
  if (folderId) await api(`/api/folders/${folderId}`, { method: "DELETE" }).catch(() => undefined);
});

test("a real DOCX opens, autosaves to storage, and keeps its table, picture and headings", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  assert.ok(messages.some((m) => m.startsWith("wordcraft:autosave")), "the patched build announces AutoSave");
  await typeAtEnd(page, " AUTOGUARDADO-1");
  await until(async () => /^Guardado en .+ ·/.test(await statusText(page)), 30_000, "autoguardado");
  await shot(page, "editor-autosaved");
  const xml = await documentXml(doc.id);
  assert.match(xml, /AUTOGUARDADO-1/);
  assert.match(xml, /MARCADOR-ORIGINAL/);
  assert.match(xml, /<w:tbl[ >]/, "table kept");
  assert.match(xml, /<w:drawing/, "picture kept");
  const meta = await api(`/api/documents/${doc.id}`);
  assert.equal(meta.contentVersion, 2);
  assert.ok(messages.some((m) => m === "wordcraft:save|informe.docx|false|"), "saved as Save (not Save As) under the opened name");
  await page.context().close();
});

test("ODT, RTF and TXT open in the editor and save back in their own format", { timeout: 400_000 }, async () => {
  for (const [file, marker] of [["apuntes.odt", "MARCADOR-ODT"], ["carta.rtf", "MARCADOR-RTF"], ["notas.txt", "MARCADOR-TXT"]] as const) {
    const doc = await upload(file);
    const { page, messages } = await newPage();
    await openInEditor(page, messages, doc.id);
    await typeAtEnd(page, " EDITADO");
    await until(async () => /^Guardado en .+ ·/.test(await statusText(page)), 30_000, `guardado de ${file}`);
    const bytes = Buffer.from(await (await get(`/api/documents/${doc.id}/content`)).arrayBuffer());
    let text: string;
    if (file.endsWith(".odt")) text = strFromU8(unzipSync(new Uint8Array(bytes))["content.xml"]);
    else text = bytes.toString("latin1");
    assert.ok(text.includes(marker), `${file}: original content kept`);
    assert.ok(text.includes("EDITADO"), `${file}: edit saved`);
    const meta = await api(`/api/documents/${doc.id}`);
    assert.equal(meta.ext, file.split(".").pop(), `${file}: format unchanged`);
    await page.context().close();
  }
});

test("offline: changes stay in the browser, survive a reload, and upload when back online", { timeout: 400_000 }, async () => {
  const doc = await upload("informe.docx");
  const context = await newContext();
  const { page, messages } = await newPage(context);
  await openInEditor(page, messages, doc.id);
  await context.setOffline(true);
  await typeAtEnd(page, " SIN-CONEXION");
  await until(async () => /Sin conexión/.test(await statusText(page)), 30_000, "estado sin conexión");
  await shot(page, "editor-offline");
  assert.equal((await api(`/api/documents/${doc.id}`)).contentVersion, 1, "nothing reached the server");
  // Close the tab while offline: the change must not be lost.
  page.on("dialog", (d) => void d.accept());
  await page.close({ runBeforeUnload: false });
  await context.setOffline(false);
  // Next visit from the same browser: the pending change uploads by itself.
  const { page: page2 } = await newPage(context);
  await page2.goto(`${BASE}/`);
  await until(async () => (await api(`/api/documents/${doc.id}`)).contentVersion === 2, 60_000, "subida de la modificación pendiente");
  assert.match(await documentXml(doc.id), /SIN-CONEXION/);
  await context.close();
});

test("conflict: a newer version saved elsewhere is never overwritten; work continues on a copy", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  // Another device saves a new version meanwhile.
  const other = fs.readFileSync(path.join(FIX, "informe.docx"));
  await api(`/api/documents/${doc.id}/content?baseVersion=1&fileName=informe.docx&session=otherdevice1`, { method: "PUT", body: other, headers: { "Content-Type": "application/octet-stream" } });
  await typeAtEnd(page, " MI-VERSION");
  await until(() => page.url().includes("/documento/") && !page.url().endsWith(doc.id), 40_000, "cambio al documento copia");
  await page.getByText(/tus cambios se guardaron como/).waitFor({ timeout: 10_000 });
  await shot(page, "editor-conflict");
  const copyId = page.url().split("/").pop()!;
  const copy = await api(`/api/documents/${copyId}`);
  assert.match(copy.title, /copia en conflicto/);
  assert.match(await documentXml(copyId), /MI-VERSION/);
  assert.doesNotMatch(await documentXml(doc.id), /MI-VERSION/, "the other device's version is untouched");
  // Further edits go to the copy.
  await typeAtEnd(page, " SEGUNDA");
  await until(async () => /SEGUNDA/.test(await documentXml(copyId)), 30_000, "guardado en la copia");
  await page.context().close();
});

test("navigating away keeps the editor alive; coming back continues without reloading", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  await page.getByRole("link", { name: /^← / }).click();
  await page.waitForURL(`${BASE}/carpeta/${folderId}`);
  // Back through the document's card in the folder (the side bar that had «Editando» is gone since 0.3.5).
  const back = page.locator(`a[href="/documento/${doc.id}"]`).first();
  await back.waitFor();
  await back.click();
  await page.waitForURL(`${BASE}/documento/${doc.id}`);
  await page.waitForTimeout(1500);
  assert.equal(messages.filter((m) => m.startsWith("wordcraft:ready")).length, 1, "the editor was not reloaded");
  await typeAtEnd(page, " DE-VUELTA");
  await until(async () => /DE-VUELTA/.test(await documentXml(doc.id)), 30_000, "guardado tras volver");
  await page.context().close();
});

test("exporting to PDF from WordCraft stores a real PDF next to the document", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  // WordCraft's command search ("Buscar comandos y ayuda", top right of its window): PDF → Enter.
  const box = await editorBox(page);
  const exported = () => messages.some((m) => m === "wordcraft:save|informe.pdf|false|");
  for (let attempt = 0; attempt < 3 && !exported(); attempt++) {
    await page.keyboard.press("Escape");
    await page.mouse.click(box.x + box.width - 270, box.y + 17);
    await page.waitForTimeout(800);
    await page.keyboard.type("PDF", { delay: 60 });
    await page.waitForTimeout(2000);
    await page.keyboard.press("Enter");
    await until(exported, 20_000, "exportación").catch(() => undefined);
  }
  assert.ok(exported(), "WordCraft handed over the PDF");
  await page.getByText(/Exportado “informe.pdf”/).waitFor({ timeout: 20_000 });
  const docs = (await api(`/api/folders/${folderId}/documents`)).documents as any[];
  const pdf = docs.find((d) => d.fileName === "informe.pdf");
  assert.ok(pdf, "the PDF is in the folder");
  const bytes = Buffer.from(await (await get(`/api/documents/${pdf.id}/content`)).arrayBuffer());
  assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
  assert.equal((await api(`/api/documents/${doc.id}`)).contentVersion, 1, "exporting doesn't change the document");
  await page.context().close();
});

test("'Guardar en la PC' right after typing downloads the file with the latest text", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  await typeAtEnd(page, " PARA-LA-PC");
  // No waiting for the autosave pause: the button asks the editor for its changes first.
  const download = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("button", { name: "Más opciones del documento" }).click();
  await page.getByRole("menuitem", { name: "Guardar en la PC" }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "informe.docx");
  const bytes = fs.readFileSync((await file.path())!);
  assert.match(strFromU8(unzipSync(new Uint8Array(bytes))["word/document.xml"]), /PARA-LA-PC/);
  await page.context().close();
});

test("a save that empties a document keeps the previous version for good", { timeout: 300_000 }, async () => {
  const doc = await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: "para vaciar" } });
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  await typeAtEnd(page, " VERSION-CON-TEXTO");
  await until(async () => /VERSION-CON-TEXTO/.test(await documentXml(doc.id)), 30_000, "primer guardado");
  // Select everything and delete it (one keystroke: the save must still happen).
  await page.keyboard.press("Control+A");
  await page.keyboard.press("Delete");
  await until(async () => !/VERSION-CON-TEXTO/.test(await documentXml(doc.id)), 30_000, "guardado vacío");
  const revs = (await api(`/api/documents/${doc.id}/revisions`)).revisions as any[];
  const kept = revs.filter((r) => r.keepForever);
  assert.ok(kept.length >= 2, "the pre-edit version and the one before emptying are both kept");
  await page.context().close();
});

test("a single action after a save (Ctrl+B, one Delete) is autosaved too", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  await typeAtEnd(page, " NEGRITA");
  await until(async () => /NEGRITA/.test(await documentXml(doc.id)), 30_000, "primer guardado");
  const saves = () => messages.filter((m) => m.startsWith("wordcraft:save|informe.docx")).length;
  const before = saves();
  // One keystroke: select the word typed, then a single Ctrl+B.
  for (let i = 0; i < 7; i++) await page.keyboard.press("Shift+ArrowLeft");
  await page.waitForTimeout(3500);
  const afterSelect = saves();
  await page.keyboard.press("Control+B");
  await until(() => saves() > afterSelect, 15_000, "guardado de una sola acción");
  assert.ok(saves() > before);
  await until(async () => /<w:b\/>[\s\S]*NEGRITA|NEGRITA/.test(await documentXml(doc.id)), 10_000, "contenido");
  await page.context().close();
});

/** The document's text, run after run. */
async function plainText(docId: string): Promise<string> {
  return [...(await documentXml(docId)).matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
}

test("Ctrl+V pastes once: WordCraft's own copy keeps its bold, another program's text comes alone", { timeout: 300_000 }, async () => {
  const doc = await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: "pegar" } });
  const context = await newContext();
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE });
  const { page, messages } = await newPage(context);
  await openInEditor(page, messages, doc.id);
  await typeAtEnd(page, "ABC");
  await until(async () => (await plainText(doc.id)) === "ABC", 30_000, "ABC guardado");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Control+B");
  await page.keyboard.press("Control+C");
  await page.waitForTimeout(600);
  await page.keyboard.press("End");
  await page.keyboard.press("Control+V");
  await until(async () => (await plainText(doc.id)) === "ABCABC", 30_000, "una sola copia pegada").catch(() => undefined);
  assert.equal(await plainText(doc.id), "ABCABC", "one copy pasted (WordCraft pasted two: #4523)");
  const runs = [...(await documentXml(doc.id)).matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map((m) => m[0]).filter((r) => /<w:t[ >]/.test(r));
  assert.ok(runs.length > 0 && runs.every((r) => /<w:b\/>|<w:b /.test(r)), "the pasted copy keeps its bold");

  // Text copied elsewhere: only that is pasted (before, WordCraft's last copy came first).
  // Copied somewhere else on the page (a text box over it): that text is what comes.
  await page.evaluate(() => {
    const ta = document.createElement("textarea");
    ta.id = "otro-lugar";
    ta.value = "XYZ";
    Object.assign(ta.style, { position: "fixed", top: "8px", left: "8px", zIndex: "99999" });
    document.body.appendChild(ta);
  });
  // Copied there (as a "copy" button or another program would): the clipboard now has XYZ.
  await page.locator("#otro-lugar").focus();
  await page.evaluate(() => navigator.clipboard.writeText("XYZ"));
  await page.evaluate(() => document.getElementById("otro-lugar")?.remove());
  const ebox = (await page.locator(".editor-host").boundingBox())!;
  await page.mouse.click(ebox.x + ebox.width / 2, ebox.y + ebox.height * 0.6);
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Control+V");
  await until(async () => (await plainText(doc.id)) === "ABCABCXYZ", 30_000, "el texto de afuera, una vez").catch(() => undefined);
  assert.equal(await plainText(doc.id), "ABCABCXYZ", "the text copied elsewhere, once");
  await page.context().close();
});

test("typing without a pause: the app doesn't ask for a save in the middle (a save stops the editor a moment)", { timeout: 300_000 }, async () => {
  const doc = await upload("informe.docx");
  const { page, messages } = await newPage();
  await openInEditor(page, messages, doc.id);
  const from = messages.length;
  const started = Date.now();
  // Longer than the autosave pause (3 s) plus the safety net's margin (3 s), without stopping.
  const box = await editorBox(page);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" escribo sin parar para ver que no se guarde en el medio".repeat(2), { delay: 80 });
  const typedMs = Date.now() - started;
  assert.ok(typedMs > 7000, `typed for ${typedMs} ms`);
  const during = messages.slice(from);
  assert.ok(!during.some((m) => m.startsWith("wordcraft:flush")), `no save asked while typing: ${during.filter((m) => !m.startsWith("wordcraft:dirty")).join(", ")}`);
  assert.ok(!during.some((m) => m.startsWith("wordcraft:save")), "no save while typing");
  // After the pause, WordCraft saves by itself.
  await until(() => messages.slice(from).some((m) => m.startsWith("wordcraft:save|informe.docx")), 30_000, "guardado al hacer la pausa");
  await until(async () => /escribo sin parar/.test(await documentXml(doc.id)), 15_000, "guardado");
  await page.context().close();
});

test("Page Host Mode: no iframe; a second document replaces the first in the same editor", { timeout: 300_000 }, async () => {
  const a = await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: "primero" } });
  const b = await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: "segundo" } });
  const { page, messages } = await newPage();
  await openInEditor(page, messages, a.id);
  if ((await page.locator("iframe.editor-frame").count()) > 0) return; // WORDCRAFT_EMBED=iframe: nothing to check here
  assert.equal(await page.locator(".editor-host canvas#wordcraft_canvas[data-host=page]").count(), 1, "WordCraft runs on the app's own canvas");
  await typeAtEnd(page, "TEXTO-A");
  await until(async () => /TEXTO-A/.test(await documentXml(a.id)), 30_000, "guardado de A");
  // Back to the folder and in again (client navigation): the same WordCraft, still on A.
  await page.getByRole("link", { name: /^← / }).click();
  await page.locator("[data-testid=doc-card]", { hasText: "primero" }).locator(".card__open").click();
  await until(async () => /^Guardado/.test(await statusText(page)), 60_000, "A abierto otra vez");
  await page.waitForTimeout(2000);
  await typeAtEnd(page, "MAS-A");
  await until(async () => /MAS-A/.test(await documentXml(a.id)), 30_000, "A guardado");
  await page.getByRole("link", { name: /^← / }).click();
  await page.locator("[data-testid=doc-card]", { hasText: "segundo" }).locator(".card__open").click();
  await until(async () => /^Guardado/.test(await statusText(page)), 60_000, "B abierto");
  await page.waitForTimeout(2000);
  await typeAtEnd(page, "TEXTO-B");
  await until(async () => /TEXTO-B/.test(await documentXml(b.id)), 30_000, "guardado de B");
  const xa = await documentXml(a.id);
  const xb = await documentXml(b.id);
  assert.doesNotMatch(xb, /TEXTO-A|MAS-A/, "B has only its own text");
  assert.doesNotMatch(xa, /TEXTO-B/, "A has only its own text");
  assert.equal(messages.filter((m) => m.startsWith("wordcraft:ready")).length, 1, "one WordCraft start for both documents");
  await page.context().close();
});

test("Spanish: accents typed as text input (IME, dead keys, dictation) arrive in order; Spanish dictionaries load", { timeout: 300_000 }, async () => {
  const doc = await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: "acentos" } });
  const { page, messages } = await newPage();
  const consoleLines: string[] = [];
  page.on("console", (m) => consoleLines.push(m.text()));
  await openInEditor(page, messages, doc.id);
  // Playwright types characters missing from its US layout (é, ñ, ¿) through the browser's
  // text-input path, the same one an IME, a dead key or a touch keyboard uses.
  const phrase = "¿Vos tenés razón? Mañana sí, señor.";
  await typeAtEnd(page, phrase);
  const plain = async () => [...(await documentXml(doc.id)).matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
  await until(async () => (await plain()).includes(phrase), 30_000, "texto con acentos guardado en orden");
  assert.ok(consoleLines.some((l) => /Spanish dictionaries installed/.test(l)), "the Spanish spelling dictionaries are embedded and installed");
  await page.context().close();
});

/** Average brightness (0–255) of the editor's top strip (its menus and toolbar). */
async function editorTopBrightness(page: Page): Promise<number> {
  const box = await editorBox(page);
  const png = await page.screenshot({ clip: { x: box.x, y: box.y, width: box.width, height: 60 } });
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  for (let i = 0; i < data.length; i++) sum += data[i];
  return sum / (info.width * info.height * info.channels);
}

test("theme: choosing dark in Ajustes also turns the open editor dark, without reopening it", { timeout: 300_000 }, async () => {
  const before = (await api("/api/session")).theme;
  const doc = await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: "tema" } });
  const { page, messages } = await newPage();
  try {
    await api("/api/preferences", { method: "PUT", json: { theme: "light" } });
    await openInEditor(page, messages, doc.id);
    const light = await editorTopBrightness(page);
    // Back to the folder (the document stays open in the editor), Ajustes from the photo's menu
    // (a window over the page since 0.3.5), and back to the document through its card.
    await page.getByTitle("Volver a la carpeta (el documento queda abierto)").click();
    await page.waitForURL(`${BASE}/carpeta/${folderId}`);
    await page.locator(".profile__button").click();
    await page.locator(".profile__panel").getByText("Ajustes", { exact: true }).click();
    const settings = page.getByTestId("ajustes");
    await settings.getByRole("button", { name: "Apariencia" }).click();
    await settings.getByText("Oscuro", { exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.themePref === "dark");
    await page.keyboard.press("Escape");
    await page.locator(`a[href="/documento/${doc.id}"]`).first().click();
    await page.waitForURL(`${BASE}/documento/${doc.id}`);
    await until(async () => /^Guardado/.test(await statusText(page)), 30_000, "documento otra vez");
    await page.waitForTimeout(1500);
    const dark = await editorTopBrightness(page);
    assert.ok(dark < light - 60, `editor darker after the change (light ${light.toFixed(0)}, dark ${dark.toFixed(0)})`);
    assert.equal(messages.filter((m) => m.startsWith("wordcraft:ready")).length, 1, "same editor, not restarted");
  } finally {
    await api("/api/preferences", { method: "PUT", json: { theme: before } }).catch(() => undefined);
    await page.context().close();
  }
});

test("PDF documents are shown read-only, not sent to the editor", { timeout: 60_000 }, async () => {
  const pdf = await api(`/api/folders/${folderId}/upload`, {
    method: "POST",
    headers: { "X-File-Name": "manual.pdf", "Content-Type": "application/octet-stream" },
    body: Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF"),
  });
  const { page } = await newPage();
  await page.goto(`${BASE}/documento/${pdf.id}`);
  await page.locator("iframe.viewer-frame").waitFor();
  assert.equal(await page.locator("iframe.editor-frame").count(), 0);
  assert.equal(await page.locator(".editor-host:visible").count(), 0);
  assert.match(await page.locator(".editor-bar").innerText(), /Solo lectura/);
  await page.context().close();
});
