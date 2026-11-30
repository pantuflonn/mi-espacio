/**
 * Ajustes (local mode): the blocks in order, each one set apart; and the sidebar that hides itself
 * (Ajustes › Apariencia › Barra lateral), chosen there, saved for the account.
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

/** Where the sidebar's right edge is now (px from the left of the window). */
const sidebarRight = (page: Page) => page.locator(".sidebar").evaluate((el) => Math.round(el.getBoundingClientRect().right));

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  await put({ sidebarAutoHide: false });
});

after(async () => {
  await put({ sidebarAutoHide: false }).catch(() => undefined);
  await browser?.close();
});

test("Ajustes: blocks in order, each set apart from the next", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/ajustes`);
  await page.locator(".set-panel").first().waitFor();
  const titles = await page.locator(".set-panel > .set-panel__head h2").allInnerTexts();
  const expected = ["Cuenta", "Apariencia", "Documentos", "Seguridad", "Servicios conectados"];
  assert.deepEqual(titles.filter((t) => expected.includes(t)), expected, `order: ${titles.join(" › ")}`);
  const look = await page.evaluate(() => {
    const panels = [...document.querySelectorAll<HTMLElement>(".set-panel")];
    const page = getComputedStyle(document.body).backgroundColor;
    const gaps = panels.slice(1).map((p, i) => p.getBoundingClientRect().top - panels[i].getBoundingClientRect().bottom);
    return { page, bgs: panels.map((p) => getComputedStyle(p).backgroundColor), radius: getComputedStyle(panels[0]).borderTopLeftRadius, gaps };
  });
  for (const bg of look.bgs) assert.notEqual(bg, look.page, "each block has its own soft background");
  assert.ok(parseFloat(look.radius) >= 8, "rounded corners");
  for (const g of look.gaps) assert.ok(g >= 12, `space between blocks (${g}px)`);
  // Theme and sidebar are together, in Apariencia.
  const apariencia = page.getByTestId("ajustes-apariencia");
  await apariencia.getByRole("radio", { name: /Oscuro/ }).waitFor();
  await apariencia.getByRole("radio", { name: /Se oculta sola/ }).waitFor();
  await page.context().close();
});

test("sidebar «Se oculta sola»: hidden at the edge, opens with the mouse, closes when it leaves, kept after reloading", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/ajustes`);
  await page.locator(".set-panel").first().waitFor();
  assert.ok((await sidebarRight(page)) >= 200, "fixed by default");

  await page.getByRole("radio", { name: /Se oculta sola/ }).check();
  await page.waitForTimeout(900);
  const strip = await sidebarRight(page);
  assert.ok(strip <= 28, `only a thin strip stays (${strip}px)`);
  const mainLeft = await page.locator(".main").evaluate((el) => el.getBoundingClientRect().left);
  assert.ok(mainLeft <= 12, `the page uses the freed width (main starts at ${mainLeft}px)`);
  // The strip you hover reaches ~70% of the way to the documents, and stops just before them.
  const docsLeft = await page.locator(".page").evaluate((el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft));
  const share = (strip - mainLeft) / (docsLeft - mainLeft);
  assert.ok(share >= 0.65 && share <= 0.75, `the strip covers ~70% of the gap to the documents (${strip}px of ${docsLeft}px, ${Math.round(share * 100)}%)`);
  assert.ok(docsLeft - strip >= 4, `a small gap stays before the documents (${docsLeft - strip}px)`);

  await page.mouse.move(4, 400);
  await page.waitForTimeout(700);
  assert.ok((await sidebarRight(page)) >= 200, "the mouse at the edge opens it");
  assert.equal(await page.locator(".sidebar nav a", { hasText: "Inicio" }).evaluate((el) => getComputedStyle(el.parentElement!).opacity), "1");

  await page.mouse.move(800, 400);
  await page.waitForTimeout(1000);
  assert.ok((await sidebarRight(page)) <= 28, "it hides again when the mouse leaves");

  // Clicking a link in it: it navigates, and still hides when the mouse leaves (focus doesn't pin it open).
  await page.mouse.move(4, 400);
  await page.waitForTimeout(700);
  await page.locator(".sidebar nav a", { hasText: "Inicio" }).click();
  await page.waitForURL(`${BASE}/`);
  await page.mouse.move(800, 400);
  await page.waitForTimeout(1000);
  assert.ok((await sidebarRight(page)) <= 28, "hidden again after using a link");

  await page.reload();
  await page.locator(".sidebar").waitFor();
  assert.ok((await sidebarRight(page)) <= 28, "kept after reloading (saved for the account)");

  // Back to «Siempre visible».
  await page.goto(`${BASE}/ajustes`);
  await page.getByRole("radio", { name: /Siempre visible/ }).check();
  await page.mouse.move(800, 400);
  await page.waitForTimeout(900);
  assert.ok((await sidebarRight(page)) >= 200, "fixed again");
  await page.reload();
  await page.locator(".set-panel").first().waitFor();
  assert.ok((await sidebarRight(page)) >= 200, "fixed after reloading");
  await page.context().close();
});

test("sidebar «Se oculta sola»: the keyboard opens it too", async () => {
  await put({ sidebarAutoHide: true });
  const page = await newPage();
  await page.goto(`${BASE}/`);
  await page.locator(".sidebar").waitFor();
  await page.mouse.move(800, 400);
  await page.locator(".sidebar nav a", { hasText: "Perfil" }).focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  assert.ok((await sidebarRight(page)) >= 200, "open while a link in it has keyboard focus");
  await put({ sidebarAutoHide: false });
  await page.context().close();
});

test("phones keep the normal bar even with «Se oculta sola»", async () => {
  await put({ sidebarAutoHide: true });
  const page = await newPage(375);
  await page.goto(`${BASE}/`);
  await page.locator(".sidebar").waitFor();
  const box = (await page.locator(".sidebar").boundingBox())!;
  assert.ok(box.x >= 0 && box.width >= 300, `the bar is across the top (${box.x}, ${box.width}px)`);
  await put({ sidebarAutoHide: false });
  await page.context().close();
});

test("sidebar: a fine line under each main entry, none under the folders, none on phones", async () => {
  await put({ sidebarAutoHide: false });
  await fetch(`${BASE}/api/folders`, { method: "POST", headers: ORIGIN, body: JSON.stringify({ name: "Prueba de líneas" }) });
  const lines = (page: Page) =>
    // No named helper inside evaluate: tsx would add a `__name` call the page doesn't have.
    page.evaluate(() => ({
      main: [...document.querySelectorAll(".sidebar .side-main > a:not(.side-editing)")].map(
        (el) => getComputedStyle(el, "::after").display !== "none" && getComputedStyle(el, "::after").content === '""' && getComputedStyle(el, "::after").height === "1px",
      ),
      folders: [...document.querySelectorAll('.sidebar nav[aria-label="Carpetas"] a')].map(
        (el) => getComputedStyle(el, "::after").display !== "none" && getComputedStyle(el, "::after").content === '""' && getComputedStyle(el, "::after").height === "1px",
      ),
    }));

  const desktop = await newPage();
  await desktop.goto(`${BASE}/`);
  await desktop.locator('.sidebar nav[aria-label="Carpetas"] a').first().waitFor();
  const d = await lines(desktop);
  assert.deepEqual(d.main, [true, true, true, true], "Inicio, Perfil, Conexiones and Ajustes each have a line");
  assert.ok(d.folders.length > 0 && d.folders.every((x) => !x), "the folder names stay plain");
  await desktop.context().close();

  const phone = await newPage(375);
  await phone.goto(`${BASE}/`);
  await phone.locator(".sidebar").waitFor();
  const p = await lines(phone);
  assert.ok(p.main.every((x) => !x), "the one-row bar on phones has no lines");
  await phone.context().close();
});

test("the preference only takes true or false", async () => {
  assert.equal((await put({ sidebarAutoHide: "sí" })).status, 400);
  assert.equal((await put({})).status, 400);
  const ok = await put({ sidebarAutoHide: false });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { sidebarAutoHide: false });
});
