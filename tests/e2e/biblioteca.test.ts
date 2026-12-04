/**
 * 0.3.8 · Perfil › Biblioteca: a thin line on the right; with the mouse over it a dark panel opens
 * beside the card (never over it nor the banner) with the shown folders; a folder shows its
 * documents; the owner chooses which ones. Local mode (the owner on their own profile):
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/biblioteca.test.ts
 * Use a temporary instance (it creates folders and changes what the profile shows).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const H = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };
let browser: Browser;

async function api<T = any>(path: string, init: { method?: string; json?: unknown } = {}): Promise<T> {
  const res = await fetch(BASE + path, { method: init.method ?? "GET", headers: H, body: init.json === undefined ? undefined : JSON.stringify(init.json) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

const stamp = Date.now();
let folderId = "";

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  folderId = (await api<{ id: string }>("/api/folders", { method: "POST", json: { name: `Facultad ${stamp}` } })).id;
  for (const t of ["Apunte 1", "Apunte 2", "Apunte 3"]) await api(`/api/folders/${folderId}/documents`, { method: "POST", json: { title: t } });
  await api("/api/profile/folders", { method: "PUT", json: { ids: [folderId] } });
});
after(async () => {
  await api("/api/profile/folders", { method: "PUT", json: { ids: [] } }).catch(() => undefined);
  await api(`/api/folders/${folderId}`, { method: "DELETE" }).catch(() => undefined);
  await browser?.close();
});

test("the line opens a dark panel beside the card with the folders; a folder shows its documents", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "es-AR", colorScheme: "light" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/perfil`);
  const line = page.getByRole("button", { name: "Biblioteca" });
  await line.waitFor();
  const lineBox = (await line.boundingBox())!;
  assert.ok(lineBox.x > 1600 - 60 && lineBox.width <= 24, `a thin line on the right (${JSON.stringify(lineBox)})`);
  assert.equal(await page.getByTestId("biblioteca").count(), 0, "closed until the mouse goes over it");

  await line.hover();
  const panel = page.getByTestId("biblioteca");
  await panel.waitFor();
  const look = await page.evaluate(() => {
    const p = document.querySelector("[data-testid=biblioteca]") as HTMLElement;
    const card = (document.querySelector(".pp-card") as HTMLElement).getBoundingClientRect();
    const cover = (document.querySelector(".pp-cover") as HTMLElement).getBoundingClientRect();
    const r = p.getBoundingClientRect();
    return { bg: getComputedStyle(p).backgroundColor, left: r.left, top: r.top, width: r.width, cardRight: card.right, coverBottom: cover.bottom };
  });
  assert.equal(look.bg, "rgb(27, 27, 29)", "dark like Inicio, even in the light theme");
  assert.ok(look.left > look.cardRight, "beside the card, not over it");
  assert.ok(look.top >= look.coverBottom, "it doesn't reach the banner");
  assert.ok(look.width <= 560, "much smaller than Inicio");

  const card = panel.locator(".pp-lib__card", { hasText: `Facultad ${stamp}` });
  assert.match(await card.innerText(), /3 documentos/);
  assert.equal(await panel.getByText("Apunte 1").count(), 0, "only folders at first");
  await card.click();
  await panel.getByRole("heading", { name: `Facultad ${stamp}` }).waitFor();
  for (const t of ["Apunte 1", "Apunte 2", "Apunte 3"]) await panel.getByRole("link", { name: new RegExp(t) }).waitFor();

  // The mouse goes away: it closes.
  await page.mouse.move(200, 600);
  await panel.waitFor({ state: "detached" });
  await ctx.close();
});

test("the owner chooses which documents of a folder are shown", async () => {
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 }, locale: "es-AR" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/perfil`);
  const line = page.getByRole("button", { name: "Biblioteca" });
  await line.click(); // a click keeps it open
  const panel = page.getByTestId("biblioteca");
  await panel.locator(".pp-lib__card", { hasText: `Facultad ${stamp}` }).click();
  await panel.getByRole("button", { name: "Elegir documentos" }).click();
  const dialog = page.getByRole("dialog", { name: /Documentos de/ });
  await dialog.getByRole("radio", { name: "Solo los que elijo" }).check();
  for (const t of ["Apunte 1", "Apunte 3"]) await dialog.getByRole("checkbox", { name: new RegExp(t) }).uncheck();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await dialog.waitFor({ state: "hidden" });
  await panel.getByText("Se ven solo los documentos que elegiste.").waitFor();
  assert.deepEqual(await panel.locator(".pp-lib__card .pp-lib__name").allInnerTexts(), ["Apunte 2"]);
  const me = await api<{ id: string }>("/api/account");
  const shelf = await api<{ folders: { documents: { title: string }[] }[] }>(`/api/people/${me.id}/shelf`);
  assert.deepEqual(
    shelf.folders[0].documents.map((d) => d.title),
    ["Apunte 2"],
  );
  // Back to all.
  await panel.getByRole("button", { name: "Elegir documentos" }).click();
  await dialog.getByRole("radio", { name: /Todos sus documentos/ }).check();
  await dialog.getByRole("button", { name: "Guardar" }).click();
  await panel.getByText(/Se ven todos sus documentos/).waitFor();
  assert.equal(await panel.locator(".pp-lib__card").count(), 3);
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await ctx.close();
});
