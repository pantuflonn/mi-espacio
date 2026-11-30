/**
 * Home and a folder use the whole width: up to 9 cards per row (folders, «Recientes» and the
 * documents of a folder), never 10; «Recientes» shows a full first row plus 4 below (13 with 9
 * columns, 12 otherwise). Narrow windows are as before.
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/nine-columns.test.ts
 * Use a temporary instance (it creates folders and documents and changes the account's preferences).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };

let browser: Browser;
const created: string[] = [];
let folderId = "";

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { ...ORIGIN, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

const setAutoHide = (v: boolean) => api("/api/preferences", { method: "PUT", body: JSON.stringify({ sidebarAutoHide: v }) });

async function open(width: number, path: string, ready: string): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: 900 }, locale: "es-AR" });
  const page = await ctx.newPage();
  await page.goto(`${BASE}${path}`);
  await page.locator(ready).first().waitFor();
  await page.waitForTimeout(500);
  return page;
}

/** Columns of a grid (or of the folder row), whether anything sticks out sideways, and the aside. */
async function layout(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const grid = document.querySelector(sel) as HTMLElement;
    const css = getComputedStyle(grid);
    const row = grid.classList.contains("grid--row");
    return {
      cols: row ? Number(grid.style.getPropertyValue("--row-cols")) : css.gridTemplateColumns.split(" ").filter(Boolean).length,
      items: grid.children.length,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
      aside: document.querySelectorAll(".page aside").length,
      freeText: document.body.innerText.includes("Espacio libre"),
    };
  }, selector);
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  for (let i = 1; i <= 11; i++) created.push((await api("/api/folders", { method: "POST", body: JSON.stringify({ name: `Col ${String(i).padStart(2, "0")}` }) })).id);
  folderId = created[0];
  for (let i = 1; i <= 14; i++) await api(`/api/folders/${folderId}/documents`, { method: "POST", body: JSON.stringify({ title: `Doc ${i}` }) });
});

after(async () => {
  await setAutoHide(false).catch(() => undefined);
  for (const id of created) await api(`/api/folders/${id}`, { method: "DELETE" }).catch(() => undefined);
  await browser?.close();
});

for (const autoHide of [false, true]) {
  const label = autoHide ? "«Se oculta sola»" : "fixed sidebar";

  test(`1920px, ${label}: 9 folders, 9 + 4 recent, 9 documents per row; no free-space box`, async () => {
    await setAutoHide(autoHide);
    const home = await open(1920, "/", "[data-testid=recent-grid] [data-testid=doc-card]");
    const folders = await layout(home, "[data-testid=folder-row]");
    assert.equal(folders.cols, 9, "9 folders per row");
    const recent = await layout(home, "[data-testid=recent-grid]");
    assert.equal(recent.cols, 9, "Recientes: 9 per row");
    assert.equal(recent.items, 13, "Recientes: 9 on top and 4 below");
    assert.ok(!recent.sideways, "no horizontal scrollbar");
    assert.equal(recent.aside, 0, "no side box");
    assert.ok(!recent.freeText, "no «Espacio libre» text");
    await home.context().close();

    const folder = await open(1920, `/carpeta/${folderId}`, "[data-testid=doc-card]");
    const docs = await layout(folder, ".page .grid");
    assert.equal(docs.cols, 9, "a folder: 9 documents per row");
    assert.ok(!docs.sideways, "no horizontal scrollbar");
    await folder.context().close();
  });
}

test("2560px: still 9 per row (the cards grow, no 10th column)", async () => {
  await setAutoHide(true);
  const home = await open(2560, "/", "[data-testid=recent-grid] [data-testid=doc-card]");
  assert.equal((await layout(home, "[data-testid=folder-row]")).cols, 9);
  assert.equal((await layout(home, "[data-testid=recent-grid]")).cols, 9);
  await home.context().close();
  await setAutoHide(false);
});

test("1280px, fixed sidebar: as before (6 per row, 12 recent)", async () => {
  await setAutoHide(false);
  const home = await open(1280, "/", "[data-testid=recent-grid] [data-testid=doc-card]");
  assert.equal((await layout(home, "[data-testid=folder-row]")).cols, 6);
  const recent = await layout(home, "[data-testid=recent-grid]");
  assert.equal(recent.cols, 6);
  assert.equal(recent.items, 12);
  await home.context().close();
});
