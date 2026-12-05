/**
 * Ajustes › Acerca de (0.3.9): the version, and the updates of the desktop app with «Actualizar
 * ahora». The window's bridge (escritorio/preload.js) is faked in the page.
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/acerca.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

let browser: Browser;

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});

after(async () => {
  await browser?.close();
});

/**
 * A fake of what escritorio/preload.js gives the page, starting at `start`. A plain string, not a
 * function: tsx adds helpers (__name) to compiled functions that don't exist in the page.
 */
const FAKE_BRIDGE = `(start) => {
  const calls = [];
  let listeners = [];
  let st = Object.assign({ version: "0.3.9", estado: "al-dia", nueva: null, progreso: null, error: null, revisado: Date.now(), instalarAlTerminar: false }, start);
  const set = (s) => { st = Object.assign({}, st, s); listeners.forEach((f) => f(st)); };
  window.__calls = calls;
  window.__setUpdate = set;
  window.miiseikEscritorio = {
    actualizacion: async () => st,
    buscar: async () => { calls.push("buscar"); set({ estado: "descargando", nueva: "0.4.0", progreso: 42 }); return st; },
    instalar: async () => { calls.push("instalar"); if (st.estado === "lista") set({ estado: "instalando" }); else set({ instalarAlTerminar: true }); return st; },
    alCambiar: (f) => { listeners.push(f); return () => { listeners = listeners.filter((x) => x !== f); }; },
  };
}`;

async function open(start?: Record<string, unknown>): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "es-AR" });
  const page = await ctx.newPage();
  if (start) await page.addInitScript({ content: `(${FAKE_BRIDGE})(${JSON.stringify(start)});` });
  await page.goto(`${BASE}/?ajustes=acerca`);
  await page.getByTestId("ajustes-acerca").waitFor();
  // The window answers a moment later (it's asynchronous).
  if (start) await page.locator(`[data-testid="update-status"][data-estado="${start.estado}"]`).waitFor();
  return page;
}

test("in a browser: the version and that updates belong to the desktop app", async () => {
  const page = await open();
  const dialog = page.getByTestId("ajustes");
  assert.ok((await dialog.locator(".set-nav button").allInnerTexts()).includes("Acerca de"), "Acerca de in the menu");
  assert.match(await page.getByTestId("app-version").innerText(), /Miiseik/);
  assert.match(await page.getByTestId("ajustes-acerca").innerText(), /navegador|ventana de la app/);
  assert.equal(await page.getByRole("button", { name: "Actualizar ahora" }).count(), 0);
  // Buscar finds it.
  await dialog.getByPlaceholder(/Buscar/).fill("actualizar");
  assert.deepEqual(await dialog.locator(".set-nav button").allInnerTexts(), ["Acerca de"]);
  await page.context().close();
});

test("up to date: «Buscar actualizaciones» finds one and shows it downloading", async () => {
  const page = await open({ estado: "al-dia" });
  assert.equal(await page.getByTestId("app-version").innerText(), "Miiseik 0.3.9");
  const status = page.getByTestId("update-status");
  assert.match(await status.innerText(), /Estás al día/);
  assert.match(await status.innerText(), /Última revisión: hoy/);
  await page.getByRole("button", { name: "Buscar actualizaciones" }).click();
  await page.locator('[data-estado="descargando"]').waitFor();
  assert.match(await status.innerText(), /0\.4\.0/);
  assert.equal(await page.getByRole("progressbar").getAttribute("aria-valuenow"), "42");
  assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls), ["buscar"]);
  // «Actualizar ahora» while it downloads: it waits and says it installs when done.
  await page.getByRole("button", { name: "Actualizar ahora" }).click();
  await page.getByText(/Se instala apenas termine/).waitFor();
  assert.ok(await page.getByRole("button", { name: "Actualizar ahora" }).isDisabled());
  await page.context().close();
});

test("ready: «Actualizar ahora» asks first, then closes to install", async () => {
  const page = await open({ estado: "lista", nueva: "0.4.0", progreso: 100 });
  assert.match(await page.getByTestId("update-status").innerText(), /0\.4\.0 está lista/);
  await page.getByTestId("ajustes-acerca").getByRole("button", { name: "Actualizar ahora" }).click();
  const confirm = page.getByRole("dialog", { name: "¿Actualizar ahora?" });
  await confirm.waitFor();
  assert.match(await confirm.innerText(), /se vuelve a abrir sola/);
  assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls), [], "nothing before confirming");
  await confirm.getByRole("button", { name: "Actualizar ahora" }).click();
  await page.locator('[data-estado="instalando"]').waitFor();
  assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls), ["instalar"]);
  await page.context().close();
});

test("without internet: the error in words and «Buscar de nuevo»", async () => {
  const page = await open({ estado: "error", error: "No hay conexión a internet." });
  assert.match(await page.getByTestId("update-status").innerText(), /No hay conexión a internet/);
  await page.getByRole("button", { name: "Buscar de nuevo" }).waitFor();
  await page.context().close();
});
