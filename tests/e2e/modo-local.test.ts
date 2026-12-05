/**
 * Modo local (0.4.1) in the desktop app's pages: the entrance offers «Usar sin cuenta»; then the app
 * opens without the social side, and «Entrar con Google» is in the profile's menu, Ajustes › Cuenta
 * and the profile page. Needs a NEW data folder and the desktop app's server with the entrance on:
 *   MI_ESPACIO_ESCRITORIO=1 STORAGE_MODE=local ALLOW_LOCAL_MODE=1 LOGIN=off SUPABASE_URL=http://127.0.0.1:9 PORT=3457 node server.js
 *   BASE_URL=http://127.0.0.1:3457 CHROME_PATH=… node --import tsx --test tests/e2e/modo-local.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3457";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

let browser: Browser;
let page: Page;

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "es-AR" });
  page = await ctx.newPage();
});

after(async () => {
  await browser?.close();
});

test("the entrance offers «Usar sin cuenta», and the app opens without signing in", async () => {
  await page.goto(`${BASE}/`);
  await page.waitForURL(/\/entrar/);
  assert.match(await page.locator("h1").innerText(), /Entrá con tu cuenta de Google/);
  const local = page.getByRole("button", { name: "Usar sin cuenta (modo local)" });
  await local.waitFor();
  assert.match(await page.locator(".entrance__local").innerText(), /sin la parte social/);
  const before = await fetch(`${BASE}/api/folders`, { headers: { Origin: BASE } });
  assert.equal(before.status, 401, "before choosing, the app is closed");
  await local.click();
  await page.waitForURL((u) => !u.pathname.startsWith("/entrar"));
  await page.locator(".topbar").waitFor();
  const r = await fetch(`${BASE}/api/folders`, { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json" }, body: JSON.stringify({ name: "Apuntes en modo local" }) });
  assert.ok(r.ok, `folders work (${r.status})`);
  const people = await fetch(`${BASE}/api/people?q=ana`, { headers: { Origin: BASE } });
  assert.equal(people.status, 403, "the social side doesn't");
});

test("the profile's menu, Ajustes › Cuenta and the profile say it's modo local and offer Google", async () => {
  await page.goto(`${BASE}/`);
  await page.locator(".profile__button").click();
  const panel = page.locator(".profile__panel");
  await panel.waitFor();
  assert.match(await panel.innerText(), /modo local/);
  assert.equal(await panel.getByRole("link", { name: "Entrar con Google" }).getAttribute("href"), "/entrar?cambiar=1");

  await page.goto(`${BASE}/?ajustes=cuenta`);
  const cuenta = page.getByTestId("ajustes-cuenta");
  await cuenta.getByText("Modo local", { exact: true }).waitFor();
  assert.match(await cuenta.innerText(), /pasan a tu cuenta/);
  const names = await page.getByTestId("ajustes").locator(".set-nav button").allInnerTexts();
  assert.ok(!names.includes("Privacidad"), "no Privacidad");
  assert.ok(!names.includes("Administración"), "no Administración");
  await page.getByTestId("ajustes").getByRole("button", { name: "Seguridad" }).click();
  await page.getByTestId("ajustes-seguridad").waitFor();
  assert.equal(await page.getByTestId("ajustes-seguridad").getByText("PIN", { exact: false }).count(), 0, "no PIN");

  await page.goto(`${BASE}/perfil`);
  await page.locator(".pp-guest").waitFor();
  assert.equal(await page.locator(".pp-stats").count(), 0, "no followers");
  assert.equal(await page.locator(".pp-handle").count(), 0, "no @username");
  await page.getByRole("button", { name: "Editar perfil" }).click();
  assert.equal(await page.getByText("Privacidad del perfil").count(), 0);
  await page.getByLabel("Bio").fill("Probando el modo local");
  await page.getByRole("button", { name: "Guardar" }).click();
  await page.getByText("Probando el modo local").waitFor();
});

test("«Entrar con Google» from modo local: the entrance explains the documents go to the account, and can go back", async () => {
  await page.goto(`${BASE}/entrar?cambiar=1`);
  assert.match(await page.locator("h1").innerText(), /Entrar con tu cuenta de Google/);
  assert.match(await page.locator(".entrance").innerText(), /pasan a tu cuenta/);
  assert.equal(await page.getByRole("button", { name: /Usar sin cuenta/ }).count(), 0, "already in modo local");
  await page.getByRole("link", { name: "Seguir en modo local" }).click();
  await page.waitForURL((u) => u.pathname === "/");
});
