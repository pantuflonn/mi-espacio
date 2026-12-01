/**
 * The profile is Mi espacio's own, in a real browser: the first time, the app asks for a name (and
 * optionally a photo) and shows nothing from the Google account; the profile's banner (the whole
 * card) and the background around it each take an image and/or a color, and others see them.
 *   BASE_URL=http://localhost:3400 CHROME_PATH=… SHOTS_DIR=… node --import tsx --test --test-concurrency=1 tests/e2e/profile-setup.test.ts
 * (the app with accounts on and the fake Google, fresh data: tests/start-accounts-env.sh)
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";
import { APP_NAME } from "../../src/shared/brand";

const BASE = process.env.BASE_URL ?? "http://localhost:3400";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR;
const ORIGIN = new URL(BASE).origin;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let browser: Browser;
const jars: Record<string, string> = {};
const ids: Record<string, string> = {};

async function login(name: string): Promise<string> {
  const start = await fetch(`${BASE}/api/auth/google/start?kind=login`, { redirect: "manual" });
  const auth = new URL(start.headers.get("location")!);
  const cb = await fetch(`${BASE}/api/auth/google/callback?state=${auth.searchParams.get("state")}&code=login.${name}.${auth.searchParams.get("nonce")}`, { redirect: "manual" });
  const token = /ws_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "")?.[1];
  assert.ok(token, `${name} signed in`);
  return token!;
}

async function api<T = any>(who: string, p: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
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
  if (!res.ok) throw new Error(`${p} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

async function pageAs(who: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "es-AR" });
  await ctx.addCookies([{ name: "ws_session", value: jars[who], domain: "localhost", path: "/" }]);
  return ctx.newPage();
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  for (const who of ["ana", "bruno"]) {
    jars[who] = await login(who);
    ids[who] = (await api(who, "/api/account")).id;
  }
});

after(async () => {
  await browser?.close();
});

test("the first time, the app asks for a name and an optional photo, nothing from Google", async () => {
  const page = await pageAs("ana");
  await page.goto(`${BASE}/`);
  await page.getByRole("heading", { name: `Tu perfil en ${APP_NAME}` }).waitFor();
  await shot(page, "perfil-inicial");
  // The fake Google sends a name ("ana") and nothing of it is filled in.
  assert.equal(await page.getByLabel("Nombre", { exact: true }).inputValue(), "");
  assert.equal(await page.locator(".setup-profile img").count(), 0, "no photo");
  const enter = page.getByRole("button", { name: `Entrar a ${APP_NAME}` });
  assert.equal(await enter.isDisabled(), true, "a name is needed");
  await page.getByLabel("Nombre", { exact: true }).fill("Ana Escritora");
  await page.locator(".setup-profile input[type=file]").setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: PNG });
  await page.locator(".setup-profile img").waitFor();
  await page.locator(".pp-handle-input input").fill("ana.escribe");
  await enter.click();
  await page.locator(".sidebar").waitFor();
  const p = await api("ana", "/api/profile");
  assert.equal(p.displayName, "Ana Escritora");
  assert.equal(p.username, "ana.escribe");
  assert.equal(p.hasOwnAvatar, true);
  await page.reload();
  await page.locator(".sidebar").waitFor();
  assert.equal(await page.getByRole("heading", { name: `Tu perfil en ${APP_NAME}` }).count(), 0, "asked only once");
  await page.context().close();
});

test("the banner: color and image, changed from the profile, seen by others", async () => {
  const page = await pageAs("ana");
  await page.goto(`${BASE}/perfil`);
  await page.getByRole("button", { name: "Cambiar banner" }).click();
  const dialog = page.getByRole("dialog", { name: "Cambiar banner" });
  await dialog.waitFor();
  await dialog.locator(".banner-swatch").nth(2).click();
  await page.waitForFunction(() => document.querySelector(".banner-swatch[data-selected=true]") !== null);
  await dialog.locator("input[type=file]").setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: PNG });
  await dialog.getByRole("button", { name: "Quitar imagen" }).waitFor();
  await shot(page, "banner-editor");
  await dialog.getByRole("button", { name: "Listo" }).click();
  // The banner covers the whole card, and its text takes a tone that reads over it.
  const card = page.locator(".pp-card");
  const bg = await card.evaluate((el) => getComputedStyle(el).backgroundImage);
  assert.match(bg, /\/api\/people\/[^/]+\/banner\?v=\d+/);
  await page.waitForFunction(() => document.querySelector(".pp-card")?.getAttribute("data-tone") !== null);
  await shot(page, "perfil-banner");

  const seen = await api("bruno", `/api/people/${ids.ana}`);
  assert.equal(seen.bannerColor, "#2563eb");
  assert.ok(seen.bannerUrl);
  const img = await fetch(BASE + seen.bannerUrl, { headers: { Cookie: `ws_session=${jars.bruno}` } });
  assert.equal(img.status, 200);
  assert.match(img.headers.get("content-type") ?? "", /^image\//);
  await page.context().close();
});

test("the background around the profile: a color or an image, only behind the card, seen by others", async () => {
  const page = await pageAs("ana");
  await page.goto(`${BASE}/perfil`);
  const layout = page.locator(".pp-layout");
  await layout.waitFor();
  const cardBefore = await page.locator(".pp-card").evaluate((el) => getComputedStyle(el).backgroundImage);
  await page.getByRole("button", { name: "Cambiar fondo" }).click();
  const dialog = page.getByRole("dialog", { name: "Cambiar fondo" });
  await dialog.waitFor();
  await dialog.locator(".banner-swatch").nth(9).click(); // a light one: the text turns dark
  await page.waitForFunction(() => document.querySelector(".pp-layout")?.getAttribute("data-tone") === "light");
  await dialog.getByRole("button", { name: "Listo" }).click();
  assert.equal(await layout.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(226, 232, 240)");
  // Only the background: the card keeps its banner, the top bar and the sidebar keep the theme's.
  assert.equal(await page.locator(".pp-card").evaluate((el) => getComputedStyle(el).backgroundImage), cardBefore);
  const bar = await page.locator(".topbar").evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.notEqual(bar, "rgb(226, 232, 240)");
  // The background fills the space around the card, down to the bottom of the window.
  const [main, box] = await Promise.all([page.locator(".main").boundingBox(), layout.boundingBox()]);
  assert.ok(main && box && box.height >= main.height - 1, "fills the area");
  await shot(page, "perfil-fondo-color");

  await page.getByRole("button", { name: "Cambiar fondo" }).click();
  await dialog.locator("input[type=file]").setInputFiles({ name: "fondo.png", mimeType: "image/png", buffer: PNG });
  await dialog.getByRole("button", { name: "Quitar imagen" }).waitFor();
  await dialog.getByRole("button", { name: "Listo" }).click();
  assert.match(await layout.evaluate((el) => getComputedStyle(el).backgroundImage), /\/api\/people\/[^/]+\/background\?v=\d+/);
  await shot(page, "perfil-fondo-imagen");

  const seen = await api("bruno", `/api/people/${ids.ana}`);
  assert.equal(seen.backgroundColor, "#e2e8f0");
  assert.ok(seen.backgroundUrl);
  const img = await fetch(BASE + seen.backgroundUrl, { headers: { Cookie: `ws_session=${jars.bruno}` } });
  assert.equal(img.status, 200);
  await page.context().close();
});
