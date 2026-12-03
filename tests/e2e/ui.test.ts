/**
 * Interface checks (local mode): the card menu stays visible next to the sidebar, the theme,
 * the profile, and wording that matches where documents are kept.
 *   BASE_URL=http://localhost:3000 CHROME_PATH=… node --import tsx --test tests/e2e/ui.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

let browser: Browser;
let folderId = "";
let original: { name: string; theme: string };

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { ...ORIGIN, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

async function newPage(width = 1280): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: "es-AR" });
  return ctx.newPage();
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const s = await api("/api/session");
  original = { name: s.profile.displayName, theme: s.theme };
  folderId = (await api("/api/folders", { method: "POST", body: JSON.stringify({ name: `AAA prueba interfaz ${Date.now()}` }) })).id;
  await api("/api/folders/reorder", { method: "POST", body: JSON.stringify({ ids: [folderId] }) });
  await api(`/api/folders/${folderId}/documents`, { method: "POST", body: JSON.stringify({ title: "doc de prueba" }) });
});

after(async () => {
  await api(`/api/folders/${folderId}`, { method: "DELETE" }).catch(() => undefined);
  await api("/api/profile", { method: "PATCH", body: JSON.stringify({ name: original.name }) }).catch(() => undefined);
  await api("/api/profile/avatar", { method: "DELETE" }).catch(() => undefined);
  await api("/api/preferences", { method: "PUT", body: JSON.stringify({ theme: original.theme }) }).catch(() => undefined);
  await browser?.close();
});

test("the menu of the card next to the sidebar opens fully visible, on top", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/`);
  const card = page.locator("[data-testid=folder-card]").first();
  await card.getByRole("button", { name: /Acciones de la carpeta/ }).click();
  const menu = page.locator(".menu__list");
  await menu.waitFor();
  const box = (await menu.boundingBox())!;
  const vw = page.viewportSize()!.width;
  assert.ok(box.x >= 0 && box.x + box.width <= vw, "inside the window horizontally");
  for (const item of ["Cambiar nombre", "Cambiar portada…", "Eliminar carpeta…"]) {
    const b = (await page.getByRole("menuitem", { name: item }).boundingBox())!;
    const onTop = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest(".menu__list"), [b.x + 5, b.y + b.height / 2]);
    assert.ok(onTop, `"${item}" is visible and clickable (not under the sidebar)`);
  }
  await page.context().close();
});

test("dark theme: chosen in Ajustes, applied at once, kept after reloading", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/?ajustes=apariencia`);
  await page.getByText("Oscuro", { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.themePref === "dark");
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(bg, "rgb(27, 27, 29)");
  await page.reload();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.themePref), "dark", "rendered dark from the start");
  assert.equal((await api("/api/session")).theme, "dark", "saved for the account");
  await page.getByText("Claro", { exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.themePref === "light");
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(255, 255, 255)");
  // Ajustes has no Drive or Gmail sections in local mode.
  assert.equal(await page.getByRole("heading", { name: "Google Drive" }).count(), 0);
  assert.equal(await page.getByRole("heading", { name: "Gmail" }).count(), 0);
  await page.context().close();
});

test("profile: the circle opens the panel; name and photo can be changed", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/`);
  await page.locator(".profile__button").click();
  const panel = page.getByRole("dialog", { name: "Tu perfil" });
  await panel.waitFor();
  assert.match(await panel.innerText(), /esta PC/);
  await panel.getByRole("button", { name: "Cambiar nombre" }).click();
  await panel.getByLabel("Nombre").fill("Francisco Prueba");
  await panel.getByRole("button", { name: "Guardar" }).click();
  await page.locator(".profile__name", { hasText: "Francisco Prueba" }).waitFor();
  assert.equal((await api("/api/session")).profile.displayName, "Francisco Prueba");
  const chooser = page.waitForEvent("filechooser");
  await panel.locator(".profile__photo").click();
  await (await chooser).setFiles({ name: "yo.png", mimeType: "image/png", buffer: PNG });
  await page.locator(".profile__button img[src^='/api/profile/avatar']").waitFor({ timeout: 15_000 });
  const res = await page.request.get(`${BASE}/api/profile/avatar`);
  assert.equal(res.status(), 200);
  await page.context().close();
});

test("local mode: no mention of Google Drive when saving or deleting", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/carpeta/${folderId}`);
  await page.locator("[data-testid=doc-card]").first().getByRole("button", { name: /Acciones del documento/ }).click();
  await page.getByRole("menuitem", { name: "Eliminar…" }).click();
  const dialog = page.getByRole("dialog", { name: "Eliminar documento" });
  await dialog.waitFor();
  const text = await dialog.innerText();
  assert.doesNotMatch(text, /Google Drive/);
  assert.match(text, /va a la papelera \(Ajustes › Papelera\)/, "0.3.7: the app's own Papelera");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
  const html = await page.content();
  assert.doesNotMatch(html, /Google Drive/, "nothing on the folder page mentions Drive");
  await page.context().close();
});
