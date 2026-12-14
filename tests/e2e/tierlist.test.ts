/**
 * 0.4.3 · Tierlists: «Nuevo documento» › Tierlist opens the tierlist editor; pictures and text are
 * added, moved to a row, renamed; a row's label and color change; Ctrl+Z undoes; everything is
 * saved and comes back after reloading; «Usar como portada» puts a picture of it on the card.
 *   BASE_URL=http://localhost:3000 CHROME_PATH=… node --import tsx --test tests/e2e/tierlist.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { strFromU8, unzipSync } from "fflate";
import { chromium, type Browser, type Page } from "playwright-core";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const ORIGIN = { Origin: new URL(BASE).origin, "Content-Type": "application/json" };
// A 2×2 PNG (red, green / blue, white).
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFElEQVR4nGP4z8DAAMIM/////w8AH+4F+7C4l8kAAAAASUVORK5CYII=", "base64");

let browser: Browser;
let folderId = "";

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, { ...init, headers: { ...ORIGIN, ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} → ${res.status} ${text}`);
  return text ? JSON.parse(text) : undefined;
}

/** What is saved on the server for this tierlist. */
async function saved(docId: string) {
  const res = await fetch(`${BASE}/api/documents/${docId}/content`, { headers: ORIGIN });
  assert.ok(res.ok, `content → ${res.status}`);
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  const data = JSON.parse(strFromU8(files["tierlist.json"]));
  return { data, files };
}

async function waitFor<T>(what: string, fn: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for ${what}${last ? `: ${last}` : ""}`);
}

async function newPage(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "es-AR" });
  return ctx.newPage();
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
  folderId = (await api("/api/folders", { method: "POST", body: JSON.stringify({ name: `AAA tierlist ${Date.now()}` }) })).id;
});

after(async () => {
  await api(`/api/folders/${folderId}`, { method: "DELETE" }).catch(() => undefined);
  await browser?.close();
});

test("a tierlist from «Nuevo documento»: pictures and text, moved, renamed, rows edited, undone, saved", async () => {
  const page = await newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.goto(`${BASE}/carpeta/${folderId}`);
  await page.getByRole("button", { name: "Nuevo documento" }).click();
  const form = page.locator("[data-testid=new-document]");
  // 0.4.8: the tierlist waits behind «Más formatos».
  await form.getByRole("button", { name: /Más formatos/ }).click();
  await form.getByRole("radio", { name: /^Tierlist/ }).check();
  assert.match(await form.innerText(), /Nombre de la tierlist/);
  await form.getByRole("textbox").fill("Mejores frutas");
  await form.getByRole("button", { name: "Crear y abrir" }).click();
  await page.waitForURL(/\/documento\//);
  const docId = page.url().split("/documento/")[1].split(/[?#]/)[0];
  const tl = page.locator("[data-testid=tierlist]");
  await tl.waitFor();
  assert.deepEqual(await tl.locator(".tl-row__label").allInnerTexts(), ["S", "A", "B", "C", "D"]);
  assert.match(await page.locator(".editor-bar__title").innerText(), /Mejores frutas\.tierlist/);
  // 0.5.0: the help line shows while the tierlist is empty.
  assert.match(await tl.locator(".tl-hint").innerText(), /Empezá con «Agregar»/);

  // A picture from the PC: into «Sin clasificar», named after the file.
  await tl.locator("input[type=file]").setInputFiles({ name: "Frutilla.png", mimeType: "image/png", buffer: PNG });
  const pool = tl.locator(".tl-pool__items");
  await pool.locator("[data-item]").first().waitFor();
  assert.equal(await pool.locator("[data-item] img").count(), 1);
  assert.equal(await pool.locator(".tl-item__name").innerText(), "Frutilla");

  // With something in it and nothing picked, no help line.
  assert.equal(await tl.locator(".tl-hint").innerText(), "", "no help line once there is something");

  // Text only: «Agregar» › Texto… (0.5.0: «Agregar» is a menu with Imágenes, Texto and Fila).
  await tl.locator(".tl-toolbar").getByRole("button", { name: "Agregar", exact: true }).click();
  await page.getByRole("menuitem", { name: "Texto…" }).click();
  await page.locator("dialog[open] input[type=text]").fill("Banana");
  await page.locator("dialog[open]").getByRole("button", { name: "Agregar" }).click();
  await pool.getByText("Banana", { exact: true }).waitFor();

  // Picked, then a click on the row's label moves it there.
  await pool.locator("[data-item]", { hasText: "Frutilla" }).click();
  await tl.locator(".tl-row__label", { hasText: /^S$/ }).click();
  const rowS = tl.locator(".tl-row").nth(0).locator(".tl-row__items");
  await rowS.locator("[data-item]").first().waitFor();
  // The keyboard: ↓ takes the picked item one row down (to A).
  await page.keyboard.press("ArrowDown");
  const rowA = tl.locator(".tl-row").nth(1).locator(".tl-row__items");
  await rowA.locator("[data-item]").first().waitFor();
  assert.equal(await rowS.locator("[data-item]").count(), 0);
  await page.keyboard.press("Escape");

  // Dragging: Banana to row B.
  const rowB = tl.locator(".tl-row").nth(2).locator(".tl-row__items");
  await pool.getByText("Banana", { exact: true }).dragTo(rowB);
  await rowB.getByText("Banana", { exact: true }).waitFor();

  // Renaming a picture (double click).
  await rowA.locator("[data-item]").first().dblclick();
  const rename = tl.locator(".tl-item__rename");
  await rename.fill("Frutilla con crema");
  await rename.press("Enter");
  await rowA.getByText("Frutilla con crema").waitFor();

  // A row's label and color.
  await tl.locator(".tl-row__label", { hasText: /^D$/ }).click();
  const editor = tl.locator(".tl-rowedit");
  await editor.getByRole("textbox").fill("Nunca");
  await editor.getByRole("radio").nth(8).click();
  await editor.getByRole("button", { name: "Listo" }).click();
  await tl.locator(".tl-row__label", { hasText: "Nunca" }).waitFor();

  // Undo puts the label back; redo brings it again.
  await tl.locator(".tl-pool__title").click();
  await page.keyboard.press("Control+z");
  await tl.locator(".tl-row__label", { hasText: /^D$/ }).waitFor();
  await page.keyboard.press("Control+y");
  await tl.locator(".tl-row__label", { hasText: "Nunca" }).waitFor();

  // Everything reaches the server.
  const { data, files } = await waitFor("the save", async () => {
    const s = await saved(docId);
    return s.data.rows[4]?.label === "Nunca" && s.data.rows[2]?.items.length === 1 ? s : undefined;
  });
  const byName = Object.fromEntries(Object.values(data.items as Record<string, { id: string; name: string; image: string | null }>).map((i) => [i.name, i]));
  assert.deepEqual(data.rows[1].items, [byName["Frutilla con crema"].id]);
  assert.deepEqual(data.rows[2].items, [byName.Banana.id]);
  assert.equal(byName.Banana.image, null);
  assert.ok(files[byName["Frutilla con crema"].image!], "the picture is in the file");
  assert.equal(data.rows[4].color, "#7f7fff");
  await page.locator("[data-testid=save-status][data-state=saved]").waitFor();

  // After reloading it is the same.
  await page.reload();
  await tl.waitFor();
  assert.deepEqual(await tl.locator(".tl-row__label").allInnerTexts(), ["S", "A", "B", "C", "Nunca"]);
  await tl.locator(".tl-row").nth(1).getByText("Frutilla con crema").waitFor();
  assert.equal(await tl.locator(".tl-row").nth(1).locator("img").count(), 1);

  // «Opciones»: the size and the names are choices that stay open; they are saved with the tierlist.
  const options = tl.locator(".tl-toolbar").getByRole("button", { name: "Opciones" });
  await options.click();
  assert.equal(await page.getByRole("menuitemradio", { name: "Medianas" }).getAttribute("aria-checked"), "true");
  await page.getByRole("menuitemradio", { name: "Grandes" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Mostrar nombres" }).click();
  assert.equal(await page.getByRole("menuitemradio", { name: "Grandes" }).getAttribute("aria-checked"), "true", "the menu stays open, showing the choice");
  await page.keyboard.press("Escape");
  await waitFor("size and names saved", async () => {
    const d = (await saved(docId)).data;
    return d.size === "l" && d.showNames === false;
  });
  // «Usar como portada»: the card shows the tierlist.
  await options.click();
  await page.getByRole("menuitem", { name: "Usar como portada" }).click();
  await waitFor("the cover", async () => (await api(`/api/documents/${docId}`)).hasCover === true);

  // Deleting an item (Supr) and the card in the folder says what it is.
  await tl.locator(".tl-row").nth(2).locator("[data-item]").click();
  await page.keyboard.press("Delete");
  await waitFor("the delete", async () => (await saved(docId)).data.rows[2].items.length === 0);
  assert.deepEqual(errors, []);
  await page.context().close();

  const docs = await api(`/api/folders/${folderId}/documents`);
  const list = Array.isArray(docs) ? docs : docs.documents;
  const mine = list.find((d: { id: string }) => d.id === docId);
  assert.equal(mine.kind, "tierlist");
  assert.equal(mine.ext, "tierlist");
});

test("a text document is still the default in «Nuevo documento»; the other formats wait behind «Más formatos»", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/carpeta/${folderId}`);
  await page.getByRole("button", { name: "Nuevo documento" }).click();
  const form = page.locator("[data-testid=new-document]");
  assert.equal(await form.getByRole("radio").count(), 0, "only the name at first: a text document");
  assert.match(await form.innerText(), /Nombre del documento/);
  // Opening the formats shows text chosen; choosing Tierlist and closing them goes back to text.
  await form.getByRole("button", { name: /Más formatos/ }).click();
  assert.equal(await form.getByRole("radio", { name: /Documento de texto/ }).isChecked(), true);
  await form.getByRole("radio", { name: /^Tierlist/ }).check();
  await form.getByRole("button", { name: /Menos formatos/ }).click();
  assert.equal(await form.getByRole("radio").count(), 0);
  assert.match(await form.innerText(), /Nombre del documento/);
  await form.getByRole("textbox").fill("Apunte común");
  await form.getByRole("button", { name: "Crear y abrir" }).click();
  await page.waitForURL(/\/documento\//);
  const docId = page.url().split("/documento/")[1].split(/[?#]/)[0];
  const d = await api(`/api/documents/${docId}`);
  assert.equal(d.ext, "docx");
  assert.equal(d.kind, "text");
  assert.equal(await page.locator("[data-testid=tierlist]").count(), 0);
  await page.context().close();
});
