/**
 * 0.3.6 · Ajustes › Privacidad (público/privado, bloquear buscando a la persona), Ajustes › Seguridad ›
 * PIN, el tema según el sistema para quien todavía no eligió, y el selector de banner y fondo que
 * acepta videos. Contra el entorno de cuentas (tests/start-accounts-env.*), con MIISEIK_PIN_PRUEBA=1
 * para que el PIN se ofrezca sin lo social:
 *   BASE_URL=http://localhost:3400 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/seguridad-privacidad.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3400";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = new URL(BASE).origin;

let browser: Browser;
let carla = "";
let bruno = "";

async function googleLogin(name: string): Promise<string> {
  const start = await fetch(`${BASE}/api/auth/google/start?kind=login&returnTo=%2F`, { redirect: "manual", headers: { Origin: ORIGIN } });
  const auth = new URL(start.headers.get("location")!);
  const cb = await fetch(`${BASE}/api/auth/google/callback?state=${auth.searchParams.get("state")}&code=login.${name}.${auth.searchParams.get("nonce")}`, { redirect: "manual" });
  const m = /ws_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "");
  assert.ok(m, `session for ${name}`);
  return m[1];
}

async function api<T = any>(session: string, path: string, init: { method?: string; json?: unknown } = {}): Promise<{ status: number; body: T }> {
  const res = await fetch(BASE + path, {
    method: init.method ?? "GET",
    headers: { Origin: ORIGIN, Cookie: `ws_session=${session}`, ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : undefined) as T };
}

async function pageAs(session: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "es-AR" });
  await ctx.addCookies([{ name: "ws_session", value: session, url: BASE }]);
  return ctx.newPage();
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  carla = await googleLogin("carla");
  bruno = await googleLogin("bruno");
  // Both need a profile name (the first time the app asks for it).
  for (const s of [carla, bruno]) await api(s, "/api/profile", { method: "PATCH", json: { name: s === carla ? "Carla" : "Bruno", setup: true } });
});

after(async () => {
  await api(carla, "/api/pin", { method: "DELETE", json: { current: "2580" } }).catch(() => undefined);
  await browser?.close();
});

test("a new account follows the system's theme until it chooses one", async () => {
  const s = await api(carla, "/api/session");
  assert.equal(s.body.theme, "system");
  const page = await pageAs(carla);
  await page.goto(`${BASE}/`);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.themePref), "system");
  await page.context().close();
});

test("Privacidad: the profile goes private and public from a switch, and the requests show there", async () => {
  const page = await pageAs(carla);
  await page.goto(`${BASE}/?ajustes=privacidad`);
  const panel = page.getByTestId("ajustes-privacidad");
  const sw = panel.getByRole("switch", { name: "Perfil privado" });
  await sw.waitFor();
  assert.equal(await sw.isChecked(), false);
  await sw.check();
  await panel.getByText(/Solicitudes para seguirte/).waitFor();
  assert.equal((await api(carla, "/api/profile")).body.private, true);
  // Bruno asks to follow: Carla accepts it from Ajustes.
  const carlaId = (await api(carla, "/api/account")).body.id;
  await api(bruno, `/api/people/${carlaId}/follow`, { method: "POST" });
  await page.reload();
  await panel.getByRole("button", { name: "Aceptar" }).click();
  await page.getByText("Bruno ahora te sigue").waitFor();
  await sw.uncheck();
  await page.getByText("Tu perfil ahora es público").waitFor();
  assert.equal((await api(carla, "/api/profile")).body.private, false);
  await page.context().close();
});

test("Privacidad: block someone by searching them, then unblock", async () => {
  const page = await pageAs(carla);
  await page.goto(`${BASE}/?ajustes=privacidad`);
  const panel = page.getByTestId("ajustes-privacidad");
  await panel.getByPlaceholder("Buscá por nombre o @usuario").fill("Bruno");
  await panel.getByRole("button", { name: "Bloquear" }).click();
  await page.getByRole("dialog", { name: "¿Bloquear a Bruno?" }).getByRole("button", { name: "Bloquear" }).click();
  await panel.getByRole("button", { name: "Desbloquear" }).waitFor();
  const blocked = (await api(carla, "/api/blocks")).body as { displayName: string }[];
  assert.deepEqual(blocked.map((b) => b.displayName), ["Bruno"]);
  await panel.getByRole("button", { name: "Desbloquear" }).click();
  await panel.getByText("No bloqueaste a nadie.").waitFor();
  await page.context().close();
});

test("Seguridad › PIN: off by default; on with 4 to 8 numbers; changing and removing it ask for it", async () => {
  assert.equal((await api(carla, "/api/pin")).body.enabled, false);
  const page = await pageAs(carla);
  await page.goto(`${BASE}/?ajustes=seguridad`);
  const panel = page.getByTestId("ajustes-seguridad");
  const sw = panel.getByRole("switch", { name: "Pedir un PIN" });
  await sw.click();
  const choose = page.getByRole("dialog", { name: "Elegí un PIN" });
  await choose.getByLabel("PIN", { exact: true }).fill("12ab34");
  assert.equal(await choose.getByLabel("PIN", { exact: true }).inputValue(), "1234", "only numbers");
  await choose.getByLabel("Repetí el PIN").fill("1235");
  await choose.getByRole("button", { name: "Activar PIN" }).click();
  await choose.getByText("Los dos PIN no coinciden").waitFor();
  await choose.getByLabel("Repetí el PIN").fill("1234");
  await choose.getByRole("button", { name: "Activar PIN" }).click();
  await page.getByText("PIN activado").waitFor();
  assert.equal(await sw.isChecked(), true);
  assert.equal((await api(carla, "/api/pin")).body.enabled, true);
  // Without the PIN, an important change is refused.
  assert.equal((await api(carla, "/api/pin", { method: "DELETE", json: {} })).status, 403);
  // Changing it: the current one first; a wrong one is refused when saving.
  await panel.getByRole("button", { name: "Cambiar PIN" }).click();
  await page.getByRole("dialog", { name: "Cambiar PIN" }).getByLabel("Tu PIN actual").fill("9999");
  await page.getByRole("dialog", { name: "Cambiar PIN" }).getByRole("button", { name: "Seguir" }).click();
  const next = page.getByRole("dialog", { name: "Elegí tu nuevo PIN" });
  await next.getByLabel("PIN", { exact: true }).fill("2580");
  await next.getByLabel("Repetí el PIN").fill("2580");
  await next.getByRole("button", { name: "Cambiar PIN" }).click();
  await next.getByText(/PIN incorrecto/).waitFor();
  await next.getByRole("button", { name: "Cancelar" }).click();
  await panel.getByRole("button", { name: "Cambiar PIN" }).click();
  await page.getByRole("dialog", { name: "Cambiar PIN" }).getByLabel("Tu PIN actual").fill("1234");
  await page.getByRole("dialog", { name: "Cambiar PIN" }).getByRole("button", { name: "Seguir" }).click();
  await next.getByLabel("PIN", { exact: true }).fill("2580");
  await next.getByLabel("Repetí el PIN").fill("2580");
  await next.getByRole("button", { name: "Cambiar PIN" }).click();
  await page.getByText("PIN cambiado").waitFor();
  // Removing it asks for it.
  await sw.click();
  const off = page.getByRole("dialog", { name: "Quitar el PIN" });
  await off.getByLabel("Tu PIN").fill("2580");
  await off.getByRole("button", { name: "Quitar PIN" }).click();
  await page.getByText("PIN desactivado").waitFor();
  assert.equal((await api(carla, "/api/pin")).body.enabled, false);
  await page.context().close();
});

test("the banner and background picker takes mp4 and webm; the photo, only images", async () => {
  const page = await pageAs(carla);
  await page.goto(`${BASE}/perfil`);
  await page.getByRole("button", { name: "Cambiar banner" }).click();
  const look = page.getByRole("dialog", { name: "Cambiar banner" });
  await look.getByRole("button", { name: /imagen o video/ }).waitFor();
  const accept = await look.locator('input[type="file"]').getAttribute("accept");
  assert.ok(accept?.includes("video/mp4") && accept.includes(".mp4") && accept.includes("video/webm"), accept ?? "");
  const photos = await page.locator('input[type="file"]').evaluateAll((els) => els.map((e) => e.getAttribute("accept") ?? ""));
  assert.equal(photos.filter((a) => a.includes("video")).length, 1, "only the banner/background picker takes videos");
  await page.context().close();
});
