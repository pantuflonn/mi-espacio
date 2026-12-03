/**
 * Ajustes (local mode) as a window over the page (like Claude's): sections on the left, the chosen
 * one on the right; the old addresses (/ajustes, /conexiones) open it; no sidebar; one thin scrollbar;
 * and Apariencia › «Barra superior transparente en el perfil», saved for the account.
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/settings-ui.test.ts
 * Use a temporary instance (it changes the account's preferences).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };

let browser: Browser;

async function put(json: unknown) {
  return fetch(`${BASE}/api/preferences`, { method: "PUT", headers: ORIGIN, body: JSON.stringify(json) });
}

async function newPage(width = 1280): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: "es-AR", reducedMotion: "no-preference" });
  return ctx.newPage();
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  await put({ profileTopbarClear: false });
});

after(async () => {
  await put({ profileTopbarClear: false }).catch(() => undefined);
  await browser?.close();
});

test("no sidebar, and Inicio scrolls with one bar only", async () => {
  for (let i = 0; i < 4; i++) await fetch(`${BASE}/api/folders`, { method: "POST", headers: ORIGIN, body: JSON.stringify({ name: `Barra ${i}` }) });
  const page = await newPage();
  await page.goto(`${BASE}/`);
  await page.locator(".topbar").waitFor();
  assert.equal(await page.locator(".sidebar").count(), 0, "no sidebar");
  const r = await page.evaluate(() => ({ doc: document.documentElement.scrollHeight, win: window.innerHeight }));
  assert.ok(r.doc <= r.win, `the window itself doesn't scroll (${r.doc} > ${r.win}): only the page does`);
  await page.context().close();
});

test("Ajustes opens over the page from the photo's menu, by sections, and closes with Escape", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/`);
  await page.locator(".profile__button").click();
  await page.getByRole("link", { name: "Ajustes" }).click();
  const dialog = page.getByTestId("ajustes");
  await dialog.waitFor();
  assert.equal(new URL(page.url()).pathname, "/", "still on the same page");
  assert.equal(new URL(page.url()).searchParams.get("ajustes"), "cuenta");
  const names = await dialog.locator(".set-nav button").allInnerTexts();
  for (const n of ["Cuenta", "Seguridad", "Apariencia", "Documentos", "Conexiones"]) assert.ok(names.includes(n), `${n} in the menu (${names.join(", ")})`);
  await dialog.getByRole("button", { name: "Apariencia" }).click();
  await dialog.getByRole("radio", { name: /Oscuro/ }).waitFor();
  await dialog.getByRole("switch").waitFor();
  assert.equal(new URL(page.url()).searchParams.get("ajustes"), "apariencia");
  // Buscar filters the menu.
  await dialog.getByPlaceholder("Buscar").fill("discord");
  assert.deepEqual(await dialog.locator(".set-nav button").allInnerTexts(), ["Conexiones"]);
  await dialog.getByPlaceholder("Buscar").press("Enter");
  await dialog.getByTestId("conn-discord").waitFor();
  await page.keyboard.press("Escape"); // clears the search first
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  assert.equal(new URL(page.url()).search, "");
  await page.context().close();
});

test("the old addresses open Ajustes at their section, keeping the result of connecting", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/conexiones?conectado=drive`);
  await page.getByTestId("ajustes").waitFor();
  const u = new URL(page.url());
  assert.equal(u.searchParams.get("ajustes"), "conexiones");
  await page.getByText("Google Drive quedó conectado.").waitFor();
  await page.goto(`${BASE}/ajustes`);
  await page.getByTestId("ajustes-cuenta").waitFor();
  await page.context().close();
});

test("«Barra superior transparente en el perfil»: only on the profile, kept after reloading", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/?ajustes=apariencia`);
  await page.getByRole("switch").check();
  await page.goto(`${BASE}/perfil`);
  await page.locator(".pp-layout").waitFor();
  assert.equal(await page.locator(".shell--clear-top").count(), 1, "clear on the profile");
  assert.equal(await page.locator(".topbar").evaluate((el) => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
  await page.goto(`${BASE}/`);
  await page.locator(".topbar").waitFor();
  assert.equal(await page.locator(".shell--clear-top").count(), 0, "not on Inicio");
  await page.goto(`${BASE}/perfil`);
  await page.locator(".pp-layout").waitFor();
  assert.equal(await page.locator(".shell--clear-top").count(), 1, "kept after reloading");
  await put({ profileTopbarClear: false });
  await page.context().close();
});

test("the preferences only take true or false", async () => {
  assert.equal((await put({ profileTopbarClear: "sí" })).status, 400);
  assert.equal((await put({ sidebarAutoHide: "sí" })).status, 400);
  assert.equal((await put({})).status, 400);
  const ok = await put({ profileTopbarClear: false });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { profileTopbarClear: false });
});
