/**
 * Home and a folder use the whole width: up to 9 cards per row (folders and the documents of a
 * folder), never 10. «Recientes» has a little smaller cards (0.3.8): up to 10 per row, a full first
 * row plus 4 below (14 with 10 columns, never fewer than 12). Since 2-dic there is no sidebar, so
 * the page starts at the left edge.
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/nine-columns.test.ts
 * Use a temporary instance (it creates folders and documents).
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
  for (const id of created) await api(`/api/folders/${id}`, { method: "DELETE" }).catch(() => undefined);
  await browser?.close();
});

test("1920px: 9 folders, 10 + 4 recent (smaller), 9 documents per row; no free-space box", async () => {
  const home = await open(1920, "/", "[data-testid=recent-grid] [data-testid=doc-card]");
  const folders = await layout(home, "[data-testid=folder-row]");
  assert.equal(folders.cols, 9, "9 folders per row");
  const recent = await layout(home, "[data-testid=recent-grid]");
  assert.equal(recent.cols, 10, "Recientes: 10 per row (a little smaller than the folders)");
  assert.equal(recent.items, 14, "Recientes: 10 on top and 4 below");
  const sizes = await home.evaluate(() => [
    (document.querySelector("[data-testid=folder-row] [data-testid=folder-card]") as HTMLElement).getBoundingClientRect().width,
    (document.querySelector("[data-testid=recent-grid] [data-testid=doc-card]") as HTMLElement).getBoundingClientRect().width,
  ]);
  assert.ok(sizes[1] < sizes[0] * 0.95 && sizes[1] > sizes[0] * 0.8, `recent cards a little smaller (${sizes.join(" vs ")})`);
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

test("2560px: still 9 folders and 10 recent per row (the cards grow, no more columns)", async () => {
  const home = await open(2560, "/", "[data-testid=recent-grid] [data-testid=doc-card]");
  assert.equal((await layout(home, "[data-testid=folder-row]")).cols, 9);
  const recent = await layout(home, "[data-testid=recent-grid]");
  assert.equal(recent.cols, 10);
  assert.equal(recent.items, 14, "the first row full");
  await home.context().close();
});

test("1280px: 7 folders per row, 8 recent per row and 12 recent", async () => {
  const home = await open(1280, "/", "[data-testid=recent-grid] [data-testid=doc-card]");
  assert.equal((await layout(home, "[data-testid=folder-row]")).cols, 7);
  const recent = await layout(home, "[data-testid=recent-grid]");
  assert.equal(recent.cols, 8);
  assert.equal(recent.items, 12);
  await home.context().close();
});
