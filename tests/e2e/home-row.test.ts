/**
 * Home (local mode): the folders stay in one row and continue to the right with a scrollbar;
 * deleting the open document's folder (or the document) removes the «✎ …» link from the sidebar.
 *   BASE_URL=http://localhost:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/home-row.test.ts
 * Use a temporary instance (it creates and deletes folders).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };

let browser: Browser;
const created: string[] = [];

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { ...ORIGIN, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

async function newFolder(name: string): Promise<string> {
  const id = (await api("/api/folders", { method: "POST", body: JSON.stringify({ name }) })).id as string;
  created.push(id);
  return id;
}

async function newPage(width: number): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: "es-AR" });
  return ctx.newPage();
}

/** Row geometry, read in the page. */
async function rowInfo(page: Page) {
  return page.evaluate(() => {
    const row = document.querySelector<HTMLElement>("[data-testid=folder-row]")!;
    const css = getComputedStyle(row);
    const content = row.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const r = row.getBoundingClientRect();
    const cards = [...row.querySelectorAll<HTMLElement>("[data-testid=folder-card]")].map((c) => c.getBoundingClientRect());
    return {
      content,
      gap: parseFloat(css.getPropertyValue("--grid-gap")),
      min: parseFloat(css.getPropertyValue("--card-min")),
      cols: Number(row.style.getPropertyValue("--row-cols")),
      scrolls: row.scrollWidth > row.clientWidth + 1,
      tops: [...new Set(cards.map((c) => Math.round(c.top)))],
      widths: cards.map((c) => c.width),
      fullyVisible: cards.filter((c) => c.left >= r.left - 1 && c.right <= r.right + 1).length,
    };
  });
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  for (let i = 1; i <= 12; i++) await newFolder(`Fila ${String(i).padStart(2, "0")}`);
});

after(async () => {
  for (const id of created) await api(`/api/folders/${id}`, { method: "DELETE" }).catch(() => undefined);
  await browser?.close();
});

for (const width of [1280, 1920, 900, 375]) {
  test(`folders stay in one row and scroll sideways (${width}px)`, async () => {
    const page = await newPage(width);
    await page.goto(`${BASE}/`);
    await page.locator("[data-testid=folder-card]").first().waitFor();
    const info = await rowInfo(page);
    assert.equal(info.tops.length, 1, "every folder card is on the same line");
    assert.ok(info.scrolls, "the row scrolls sideways when it doesn't fit");
    // Same size the grid gives them: auto-fill with minmax(--card-min, 1fr), at most 9 columns on Home.
    const cols = Math.max(1, Math.min(9, Math.floor((info.content + info.gap) / (info.min + info.gap))));
    assert.equal(info.cols, cols, "--row-cols matches the grid's column count");
    const expected = (info.content - (cols - 1) * info.gap) / cols;
    for (const w of info.widths) assert.ok(Math.abs(w - expected) < 1.5, `card ${w}px ≈ ${expected}px`);
    assert.equal(info.fullyVisible, cols, "as many whole cards visible as the grid had columns");
    await page.context().close();
  });
}

test("a new folder created from Home is scrolled into view", async () => {
  const page = await newPage(1280);
  await page.goto(`${BASE}/`);
  await page.locator("[data-testid=folder-card]").first().waitFor();
  const name = `Zeta nueva ${Date.now()}`;
  await page.getByRole("button", { name: "Nueva carpeta" }).click();
  const dialog = page.getByRole("dialog", { name: "Nueva carpeta" });
  await dialog.getByRole("textbox").fill(name);
  await dialog.getByRole("button", { name: "Crear", exact: true }).click();
  const card = page.locator("[data-testid=folder-card]", { hasText: name });
  await card.waitFor();
  await page.waitForTimeout(900);
  const visible = await card.evaluate((el) => {
    const row = el.parentElement!.getBoundingClientRect();
    const c = el.getBoundingClientRect();
    return c.left >= row.left - 1 && c.right <= row.right + 1;
  });
  const id = (await api("/api/folders")).folders.find((f: { name: string }) => f.name === name)?.id;
  if (id) created.push(id);
  assert.ok(visible, "the new folder is visible without scrolling by hand");
  // The card menu still opens fully on top (it floats outside the scrolling row).
  await card.getByRole("button", { name: /Acciones de la carpeta/ }).click();
  const box = (await page.locator(".menu__list").boundingBox())!;
  assert.ok(box.x >= 0 && box.x + box.width <= 1280, "menu inside the window");
  await page.context().close();
});

/** Opens the document from its folder (client navigation, so the editor stays alive) and comes back. */
async function openDocAndReturn(page: Page, folderId: string, title: string) {
  await page.goto(`${BASE}/carpeta/${folderId}`);
  await page.locator("[data-testid=doc-card]", { hasText: title }).locator(".card__open").click();
  await page.waitForURL(/\/documento\//);
  await page.waitForTimeout(2500);
  await page.goBack();
  await page.waitForURL(new RegExp(`/carpeta/${folderId}`));
  await page.locator(".sidebar .side-editing").waitFor({ timeout: 10_000 });
}

test("deleting the open document's folder from Home removes «✎ …» from the sidebar", async () => {
  const folderId = await newFolder(`AAA borrar ${Date.now()}`);
  await api(`/api/folders/${folderId}/documents`, { method: "POST", body: JSON.stringify({ title: "pruebaaaa" }) });
  const page = await newPage(1280);
  await openDocAndReturn(page, folderId, "pruebaaaa");
  await page.getByRole("link", { name: "← Inicio" }).click();
  await page.waitForURL(`${BASE}/`);
  assert.equal(await page.locator(".sidebar .side-editing").count(), 1, "precondition: the open document shows in the sidebar");
  const card = page.locator("[data-testid=folder-card]", { hasText: "AAA borrar" });
  await card.getByRole("button", { name: /Acciones de la carpeta/ }).click();
  await page.getByRole("menuitem", { name: "Eliminar carpeta…" }).click();
  await page.getByRole("button", { name: "Eliminar", exact: true }).click();
  await card.waitFor({ state: "detached" });
  assert.equal(await page.locator(".sidebar .side-editing").count(), 0, "no «✎ …» link left");
  assert.equal(await page.locator(".sidebar nav[aria-label=Carpetas] a", { hasText: "AAA borrar" }).count(), 0, "not in the folder list");
  await page.context().close();
});

test("deleting the open document from its folder removes «✎ …» from the sidebar", async () => {
  const folderId = await newFolder(`AAA doc ${Date.now()}`);
  await api(`/api/folders/${folderId}/documents`, { method: "POST", body: JSON.stringify({ title: "borrame" }) });
  const page = await newPage(1280);
  await openDocAndReturn(page, folderId, "borrame");
  const card = page.locator("[data-testid=doc-card]", { hasText: "borrame" });
  await card.getByRole("button", { name: /Acciones del documento/ }).click();
  await page.getByRole("menuitem", { name: "Eliminar…" }).click();
  await page.getByRole("button", { name: "Eliminar", exact: true }).click();
  await card.waitFor({ state: "detached" });
  assert.equal(await page.locator(".sidebar .side-editing").count(), 0, "no «✎ …» link left");
  await page.context().close();
});
