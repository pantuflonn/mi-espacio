/**
 * Getting around (0.4.7), in a real browser against the accounts test server (tests/start-accounts-env.*):
 * «←» at the top left goes back (a follower's profile → the list of followers, still open), two
 * clicks on the photo go to your profile, «Cerrar sesión» is apart, and the bell shows the inbox
 * (its answer from the cloud is simulated here: this server has no cloud).
 *   BASE_URL=http://localhost:3400 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/navegacion.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3400";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR;
const ORIGIN = new URL(BASE).origin;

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
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: "es-AR" });
  await ctx.addCookies([{ name: "ws_session", value: jars[who], domain: "localhost", path: "/" }]);
  return ctx.newPage();
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  for (const who of ["ana", "bruno", "carla"]) {
    jars[who] = await login(who);
    ids[who] = (await api(who, "/api/account")).id;
    await api(who, "/api/profile", { method: "PATCH", json: { name: who[0].toUpperCase() + who.slice(1), setup: true } });
  }
  for (const who of ["bruno", "carla"]) await api(who, `/api/people/${ids.ana}/follow`, { method: "POST" }).catch(() => undefined);
});

after(async () => {
  await browser?.close();
});

test("«←»: from a follower's profile back to the list of followers, still open", async () => {
  const page = await pageAs("ana");
  await page.goto(`${BASE}/perfil`);
  const back = page.getByRole("button", { name: "Atrás" });
  await back.waitFor();
  assert.equal(await back.isDisabled(), true, "nothing before the first page");
  await page.getByRole("button", { name: /seguidores/ }).first().click();
  await page.waitForURL(/\/perfil\?lista=seguidores$/);
  const dialog = page.getByRole("dialog", { name: "Seguidores" });
  await dialog.getByText("Bruno", { exact: true }).waitFor();
  await shot(page, "nav-lista");
  await dialog.getByText("Bruno", { exact: true }).click();
  await page.waitForURL(new RegExp(`/perfil/${ids.bruno}$`));
  await page.getByRole("heading", { name: "Bruno" }).first().waitFor();
  assert.equal(await page.getByRole("dialog", { name: "Seguidores" }).count(), 0, "the list closed on the way");
  assert.equal(await back.isDisabled(), false);
  await back.click();
  await page.waitForURL(/\/perfil\?lista=seguidores$/);
  await page.getByRole("dialog", { name: "Seguidores" }).getByText("Carla", { exact: true }).waitFor();
  // Next one in the list, and back again.
  await page.getByRole("dialog", { name: "Seguidores" }).getByText("Carla", { exact: true }).click();
  await page.waitForURL(new RegExp(`/perfil/${ids.carla}$`));
  await back.click();
  await page.getByRole("dialog", { name: "Seguidores" }).waitFor();
  // The «Seguidos» tab is kept in the address too; closing the list takes it out.
  await page.getByRole("tab", { name: "Seguidos" }).click();
  await page.waitForURL(/\/perfil\?lista=seguidos$/);
  await page.getByRole("dialog", { name: "Seguidos" }).getByRole("button", { name: "Cerrar" }).last().click();
  await page.waitForURL(/\/perfil$/);
  await page.context().close();
});

test("the photo: one click opens the panel, two go to your profile; «Cerrar sesión» apart and always asks", async () => {
  const page = await pageAs("ana");
  await page.goto(`${BASE}/`);
  const photo = page.getByRole("button", { name: /^Perfil de/ });
  await photo.click();
  const panel = page.getByRole("dialog", { name: "Tu perfil" });
  await panel.waitFor();
  assert.equal(await panel.locator(".profile__actions").getByText("Cerrar sesión").count(), 0, "not beside «Ver mi perfil»");
  assert.equal(await panel.locator(".profile__leave").getByRole("button", { name: "Cerrar sesión" }).count(), 1);
  await shot(page, "nav-panel");
  // Saying no keeps the session.
  page.once("dialog", (d) => void d.dismiss());
  await panel.getByRole("button", { name: "Cerrar sesión" }).click();
  await page.waitForTimeout(300);
  assert.equal(new URL(page.url()).pathname, "/");
  assert.equal((await api("ana", "/api/account")).id, ids.ana, "still signed in");
  await page.keyboard.press("Escape");
  await photo.dblclick();
  await page.waitForURL(/\/perfil$/);
  assert.equal(await page.getByRole("dialog", { name: "Tu perfil" }).count(), 0, "the panel doesn't stay open");
  await page.context().close();
});

test("the bell: a red number with what's new; opening it marks it seen; a notice takes you there", async () => {
  const page = await pageAs("ana");
  // Without the cloud there is no bell.
  await page.goto(`${BASE}/`);
  await page.getByRole("button", { name: /^Perfil de/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /Bandeja de entrada/ }).count(), 0);

  const now = Date.now();
  let seenAt = now - 60_000;
  const seenPosts: unknown[] = [];
  const items = [
    { id: "c:1", kind: "reply", at: now - 1000, person: { id: ids.carla, name: "Carla", username: "carla", avatarUrl: null }, href: `/perfil/${ids.carla}`, docTitle: "Apuntes", text: "Gracias por la respuesta" },
    { id: "r:2", kind: "request", at: now - 5000, person: { id: ids.bruno, name: "Bruno", username: "bruno", avatarUrl: null }, href: `/perfil/${ids.bruno}` },
    { id: "f:3", kind: "follow", at: now - 3_600_000, person: { id: ids.bruno, name: "Bruno", username: "bruno", avatarUrl: null }, href: `/perfil/${ids.bruno}` },
  ];
  await page.route("**/api/inbox", (r) => r.fulfill({ json: { available: true, items, seenAt, unread: items.filter((i) => i.at > seenAt).length } }));
  await page.route("**/api/inbox/seen", (r) => {
    const body = r.request().postDataJSON() as { upTo: number };
    seenPosts.push(body);
    seenAt = body.upTo;
    return r.fulfill({ json: { seenAt } });
  });
  await page.reload();
  const bell = page.getByRole("button", { name: /Bandeja de entrada/ });
  await bell.waitFor();
  assert.equal(await bell.locator(".inbox__count").textContent(), "2", "the follow from an hour ago was already seen");
  await bell.click();
  const panel = page.getByRole("dialog", { name: "Bandeja de entrada" });
  await panel.getByText("te respondió en «Apuntes»").waitFor();
  await panel.getByText("quiere seguirte").waitFor();
  await panel.getByText("te empezó a seguir").waitFor();
  assert.equal(await panel.locator(".inbox__item--new").count(), 2);
  assert.equal(await panel.getByRole("button", { name: "Aceptar" }).count(), 1);
  await shot(page, "nav-bandeja");
  await page.waitForTimeout(200);
  assert.deepEqual(seenPosts, [{ upTo: now - 1000 }]);
  assert.equal(await bell.locator(".inbox__count").count(), 0, "no red number once seen");
  await panel.getByText("Gracias por la respuesta").click();
  await page.waitForURL(new RegExp(`/perfil/${ids.carla}$`));
  assert.equal(await page.getByRole("dialog", { name: "Bandeja de entrada" }).count(), 0);
  await page.context().close();
});
