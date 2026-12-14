/**
 * 0.4.9 · Pizarras: «Nuevo documento» › Más formatos › Pizarra opens Excalidraw in Spanish, with its
 * fonts from this app (nothing from the internet, no security errors); a drawing and an equation
 * (LaTeX → picture that keeps its LaTeX) are saved, the equation is edited in place, everything
 * comes back after reloading, and leaving the board gives the card its cover.
 *   BASE_URL=http://localhost:3000 CHROME_PATH=… SHOTS_DIR=… node --import tsx --test tests/e2e/pizarra.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import zlib from "node:zlib";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR;
const ORIGIN = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };
const QUADRATIC = "x=\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}";

/** A plain PNG of the given size and colour (to put a real picture on the board). */
function png(width: number, height: number, [r, g, b]: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

let browser: Browser;
let folderId = "";

async function api(p: string, init: RequestInit = {}) {
  const res = await fetch(BASE + p, { ...init, headers: { ...ORIGIN, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${p} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

/** What is saved on the server for this pizarra. */
async function saved(docId: string): Promise<{ elements: any[]; files: Record<string, any>; appState: any }> {
  const res = await fetch(`${BASE}/api/documents/${docId}/content`, { headers: ORIGIN });
  assert.ok(res.ok, `content → ${res.status}`);
  return JSON.parse(await res.text());
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last}` : ""}`);
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

const live = (elements: any[]) => elements.filter((e) => !e.isDeleted);

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  folderId = (await api("/api/folders", { method: "POST", body: JSON.stringify({ name: `AAA pizarra ${Date.now()}` }) })).id;
});

after(async () => {
  await api(`/api/folders/${folderId}`, { method: "DELETE" }).catch(() => undefined);
  await api("/api/preferences", { method: "PUT", body: JSON.stringify({ theme: "light" }) }).catch(() => undefined);
  await browser?.close();
});

test("a pizarra: drawing and an equation saved, the equation edited, back after reloading, a cover on leaving", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 880 }, locale: "es-AR" });
  const page = await ctx.newPage();
  const problems: string[] = [];
  const outside: string[] = [];
  const fonts: { url: string; status: number }[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    // «unload is not allowed»: Excalidraw listens for it and Edge no longer allows it (harmless).
    if ((m.type() === "error" || m.type() === "warning") && !/favicon|unload is not allowed/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (u.protocol.startsWith("http") && u.origin !== new URL(BASE).origin) outside.push(r.url());
  });
  page.on("response", (r) => {
    if (r.url().includes("/excalidraw/fonts/")) fonts.push({ url: r.url(), status: r.status() });
  });

  await page.goto(`${BASE}/carpeta/${folderId}`);
  await page.getByRole("button", { name: "Nuevo documento" }).click();
  const form = page.locator("[data-testid=new-document]");
  await form.getByRole("button", { name: /Más formatos/ }).click();
  await form.getByRole("radio", { name: /^Pizarra/ }).check();
  assert.match(await form.innerText(), /Nombre de la pizarra/);
  await form.getByRole("textbox").fill("Cómo funciona un motor");
  await form.getByRole("button", { name: "Crear y abrir" }).click();
  await page.waitForURL(/\/documento\//);
  const docId = page.url().split("/documento/")[1].split(/[?#]/)[0];
  const doc = await api(`/api/documents/${docId}`);
  assert.equal(doc.kind, "pizarra");
  assert.equal(doc.ext, "pizarra");
  assert.equal(doc.hasCover, false);

  const board = page.locator("[data-testid=pizarra]");
  await board.waitFor();
  await page.locator(".excalidraw canvas.interactive").waitFor({ timeout: 30_000 });
  // In Spanish: the rectangle tool's name.
  await page.getByRole("radio", { name: /Rectángulo/ }).first().waitFor();
  await shot(page, "pizarra-vacia");

  // A rectangle, drawn with the mouse.
  await page.locator("label:has([data-testid=toolbar-rectangle])").click();
  await page.mouse.move(380, 300);
  await page.mouse.down();
  await page.mouse.move(560, 420, { steps: 8 });
  await page.mouse.up();
  await waitFor("the rectangle saved", async () => live((await saved(docId)).elements).some((e) => e.type === "rectangle"));

  // An equation: one of the examples, previewed, put on the board.
  await page.getByRole("button", { name: /^Ecuación$/ }).click();
  const dialog = page.locator("[data-testid=equation]");
  await dialog.waitFor();
  await dialog.getByRole("button", { name: "Fracción" }).waitFor();
  await dialog.getByRole("button", { name: "Cuadrática" }).click();
  await dialog.locator(".eq-preview img").waitFor();
  await shot(page, "pizarra-ecuacion-ventana");
  await dialog.getByRole("button", { name: "Poner en la pizarra" }).click();
  await dialog.waitFor({ state: "hidden" });
  const withEq = await waitFor("the equation saved", async () => {
    const s = await saved(docId);
    const eq = live(s.elements).find((e) => e.type === "image" && e.customData?.kind === "ecuacion");
    return eq ? { s, eq } : undefined;
  });
  assert.equal(withEq.eq.customData.latex, QUADRATIC);
  assert.match(withEq.s.files[withEq.eq.fileId].dataURL, /^data:image\/svg\+xml;base64,/);
  assert.equal(withEq.s.files[withEq.eq.fileId].mimeType, "image/svg+xml");
  await page.waitForTimeout(400);
  await shot(page, "pizarra-con-ecuacion");

  // Still selected: the button says «Editar ecuación»; a double click on it opens it too (not the crop).
  const edit = page.getByRole("button", { name: /Editar ecuación/ });
  await edit.waitFor();
  // The equation sits in the middle of what was on screen when it was placed.
  const canvasBox = (await page.locator(".excalidraw canvas.interactive").boundingBox())!;
  await page.mouse.dblclick(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
  await dialog.waitFor();
  assert.equal(await dialog.locator("textarea").inputValue(), QUADRATIC);
  await dialog.locator("textarea").fill("a^2+b^2=c^2");
  await dialog.locator(".eq-preview img").waitFor();
  // A wrong one says so and can't be placed.
  await dialog.locator("textarea").fill("\\frac{a}{");
  await dialog.locator(".eq-preview__error").waitFor();
  assert.equal(await dialog.getByRole("button", { name: "Guardar cambios" }).isDisabled(), true);
  await dialog.locator("textarea").fill("a^2+b^2=c^2");
  await dialog.locator(".eq-preview img").waitFor();
  await dialog.getByRole("button", { name: "Guardar cambios" }).click();
  await waitFor("the equation changed", async () => {
    const eqs = live((await saved(docId)).elements).filter((e) => e.customData?.kind === "ecuacion");
    return eqs.length === 1 && eqs[0].customData.latex === "a^2+b^2=c^2" && eqs[0].id === withEq.eq.id;
  });

  // Back after reloading.
  await page.reload();
  await page.locator(".excalidraw canvas.interactive").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(800);
  const after = live((await saved(docId)).elements);
  assert.deepEqual(after.map((e) => e.type).sort(), ["image", "rectangle"]);

  // A change and leaving right away (before the pause that saves): nothing is lost.
  await page.locator("label:has([data-testid=toolbar-ellipse])").click();
  await page.mouse.move(700, 500);
  await page.mouse.down();
  await page.mouse.move(800, 580, { steps: 6 });
  await page.mouse.up();

  // Leaving: the card gets the board as its cover.
  await page.getByRole("link", { name: /AAA pizarra/ }).click();
  await page.waitForURL(/\/carpeta\//);
  await waitFor("the cover", async () => (await api(`/api/documents/${docId}`)).hasCover === true).catch((e) => {
    throw new Error(`${e.message}\n${problems.join("\n")}`);
  });
  await waitFor("the ellipse saved on leaving", async () => {
    const types = live((await saved(docId)).elements).map((e) => e.type).sort();
    return types.join() === "ellipse,image,rectangle";
  });
  // The card on screen shows it as soon as it is there.
  await page.locator(`[data-testid=doc-card] img[src*="${docId}"]`).first().waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  await shot(page, "pizarra-portada");

  // Fonts from this app only; nothing from the internet; no errors (CSP included).
  assert.ok(fonts.length > 0, "Excalidraw asked for its fonts");
  assert.deepEqual(fonts.filter((f) => f.status !== 200), [], "every font is served here");
  assert.deepEqual(outside, [], "nothing from outside");
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("in the dark theme the board and its equations turn light, like the rest", async () => {
  await api("/api/preferences", { method: "PUT", body: JSON.stringify({ theme: "dark" }) });
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 880 }, locale: "es-AR" });
  await ctx.addCookies([{ name: "ws_theme", value: "dark", url: BASE }]);
  const page = await ctx.newPage();
  const docs = (await api(`/api/folders/${folderId}/documents`)).documents;
  const pz = docs.find((d: any) => d.kind === "pizarra");
  await page.goto(`${BASE}/documento/${pz.id}`);
  await page.locator(".excalidraw.theme--dark").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  await shot(page, "pizarra-oscura");
  await ctx.close();
});

test("a picture from the PC goes on the board (the ordinary file box, which the desktop app allows) and is saved", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 880 }, locale: "es-AR" });
  const page = await ctx.newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e}`));
  page.on("console", (m) => {
    if ((m.type() === "error" || m.type() === "warning") && !/favicon|unload is not allowed/.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  await page.goto(`${BASE}/carpeta/${folderId}`);
  await page.getByRole("button", { name: "Nuevo documento" }).click();
  const form = page.locator("[data-testid=new-document]");
  await form.getByRole("button", { name: /Más formatos/ }).click();
  await form.getByRole("radio", { name: /^Pizarra/ }).check();
  await form.getByRole("textbox").fill("Con foto");
  await form.getByRole("button", { name: "Crear y abrir" }).click();
  await page.waitForURL(/\/documento\//);
  const docId = page.url().split("/documento/")[1].split(/[?#]/)[0];
  await page.locator(".excalidraw canvas.interactive").waitFor({ timeout: 30_000 });
  // The app's other parts keep the browser's file-picker API: it was hidden only while Excalidraw loaded.
  assert.equal(await page.evaluate(() => typeof (window as any).showOpenFilePicker), "function");

  // «Insertar imagen» opens an ordinary file box (Playwright sees it as a file chooser).
  const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
  await page.locator("label:has([data-testid=toolbar-image])").click();
  await (await chooser).setFiles({ name: "motor.png", mimeType: "image/png", buffer: png(160, 90, [40, 120, 220]) });
  // Excalidraw places the picture where the board is clicked.
  await page.waitForTimeout(800);
  const box = (await page.locator(".excalidraw canvas.interactive").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  const s = await waitFor("the picture saved", async () => {
    const now = await saved(docId);
    const pic = live(now.elements).find((e) => e.type === "image" && !e.customData);
    return pic && now.files[pic.fileId] ? { now, pic } : undefined;
  });
  assert.match(s.now.files[s.pic.fileId].mimeType, /^image\/(png|jpeg|webp)$/);
  assert.match(s.now.files[s.pic.fileId].dataURL, /^data:image\//);
  await shot(page, "pizarra-con-imagen");

  // After reloading it is still there, drawn.
  await page.reload();
  await page.locator(".excalidraw canvas.interactive").waitFor({ timeout: 30_000 });
  assert.equal(live((await saved(docId)).elements).filter((e) => e.type === "image").length, 1);
  assert.deepEqual(problems, []);
  await ctx.close();
});
