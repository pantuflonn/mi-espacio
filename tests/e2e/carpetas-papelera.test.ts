/**
 * 0.3.7 · Folders inside folders (they show only inside their folder, never on Inicio) and Ajustes ›
 * Papelera (deleting sends there; «Deshacer» and Restaurar put it back; Eliminar para siempre; «Vaciar
 * sola» off until turned on). Local mode:
 *   BASE_URL=http://127.0.0.1:3456 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/carpetas-papelera.test.ts
 * Use a temporary instance (it creates and deletes folders).
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chromium, type Browser, type Page } from "playwright-core";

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

async function newPage(): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: "es-AR" });
  return ctx.newPage();
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true });
});
after(async () => {
  await api("/api/papelera", { method: "PUT", json: { autoEmpty: false } }).catch(() => undefined);
  await browser?.close();
});

const stamp = Date.now();
let facultad = "";
let calculos = "";

test("a folder inside a folder: shows inside it, with where you are, and never on Inicio", async () => {
  facultad = (await api<{ id: string }>("/api/folders", { method: "POST", json: { name: `Facultad ${stamp}` } })).id;
  const page = await newPage();
  await page.goto(`${BASE}/carpeta/${facultad}`);
  await page.getByRole("button", { name: "Nueva carpeta", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: /Nueva carpeta en/ });
  await dialog.getByRole("textbox").fill("Cálculos matemáticos");
  await dialog.getByRole("button", { name: "Crear" }).click();
  const sub = page.getByTestId("subfolders").locator("[data-testid=folder-card]", { hasText: "Cálculos matemáticos" });
  await sub.waitFor();
  assert.match(await page.locator("[data-testid=folder-card]", { hasText: "Cálculos" }).innerText(), /0 documentos/);
  calculos = (await api<{ folders: { id: string; name: string }[] }>(`/api/folders/${facultad}/folders`)).folders[0].id;
  await sub.locator(".card__open").click();
  await page.waitForURL(`${BASE}/carpeta/${calculos}`);
  const crumbs = page.getByRole("navigation", { name: "Dónde estás" });
  await crumbs.getByRole("link", { name: `Facultad ${stamp}` }).waitFor();
  assert.match(await crumbs.innerText(), /Inicio[\s\S]*Facultad[\s\S]*Cálculos matemáticos/);
  // Inicio: only Facultad (with «1 carpeta»).
  await page.goto(`${BASE}/`);
  const row = page.getByTestId("folder-row");
  await row.locator("[data-testid=folder-card]", { hasText: `Facultad ${stamp}` }).waitFor();
  assert.equal(await row.locator("[data-testid=folder-card]", { hasText: "Cálculos matemáticos" }).count(), 0, "not on Inicio");
  assert.match(await row.locator("[data-testid=folder-card]", { hasText: `Facultad ${stamp}` }).innerText(), /1 carpeta/);
  await page.context().close();
});

test("a document can be moved into a folder inside another one", async () => {
  const doc = await api<{ id: string }>(`/api/folders/${facultad}/documents`, { method: "POST", json: { title: `Para mover ${stamp}` } });
  const page = await newPage();
  await page.goto(`${BASE}/carpeta/${facultad}`);
  const card = page.locator("[data-testid=doc-card]", { hasText: `Para mover ${stamp}` });
  await card.getByRole("button", { name: /Acciones del documento/ }).click();
  await page.getByRole("menuitem", { name: "Mover a otra carpeta…" }).click();
  const dialog = page.getByRole("dialog", { name: /Mover/ });
  await dialog.getByRole("combobox").selectOption({ label: `Facultad ${stamp} › Cálculos matemáticos` });
  await dialog.getByRole("button", { name: "Mover", exact: true }).click();
  await card.waitFor({ state: "detached" });
  assert.equal((await api<{ folderId: string }>(`/api/documents/${doc.id}`)).folderId, calculos);
  await page.context().close();
});

test("deleting sends to the Papelera; «Deshacer» brings it back", async () => {
  const page = await newPage();
  await page.goto(`${BASE}/carpeta/${calculos}`);
  const card = page.locator("[data-testid=doc-card]", { hasText: `Para mover ${stamp}` });
  await card.getByRole("button", { name: /Acciones del documento/ }).click();
  await page.getByRole("menuitem", { name: "Eliminar…" }).click();
  const confirm = page.getByRole("dialog", { name: "Eliminar documento" });
  assert.match(await confirm.innerText(), /va a la papelera \(Ajustes › Papelera\)[\s\S]*Queda ahí hasta que la vacíes/);
  await confirm.getByRole("button", { name: "Mover a la papelera" }).click();
  await card.waitFor({ state: "detached" });
  await page.locator(".toast", { hasText: "se movió a la papelera" }).getByRole("button", { name: "Deshacer" }).click();
  await card.waitFor();
  await page.context().close();
});

test("Ajustes › Papelera: a folder with what is inside; Restaurar puts it back; Eliminar para siempre; «Vaciar sola»", async () => {
  await api(`/api/folders/${facultad}`, { method: "DELETE" });
  const page = await newPage();
  await page.goto(`${BASE}/?ajustes=papelera`);
  const panel = page.getByTestId("ajustes-papelera");
  const item = panel.locator(".trash-item", { hasText: `Facultad ${stamp}` });
  await item.waitFor();
  assert.match(await item.innerText(), /Carpeta con 1 carpeta y 1 documento[\s\S]*estaba en Inicio/);
  assert.equal(await panel.locator(".trash-item", { hasText: "Cálculos matemáticos" }).count(), 0, "what went with the folder isn't listed apart");
  const sw = panel.getByRole("switch", { name: /Borrar lo que tenga más de 7 días/ });
  assert.equal(await sw.isChecked(), false, "off until turned on");
  await item.getByRole("button", { name: "Restaurar" }).click();
  await page.locator(".toast", { hasText: "volvió a Inicio" }).waitFor();
  await item.waitFor({ state: "detached" });
  assert.equal((await api<{ folders: { id: string }[] }>(`/api/folders/${facultad}/folders`)).folders.length, 1, "with its folder inside");

  // Eliminar para siempre.
  const doc = await api<{ id: string }>(`/api/folders/${calculos}/documents`, { method: "POST", json: { title: `Borrar para siempre ${stamp}` } });
  await api(`/api/documents/${doc.id}`, { method: "DELETE" });
  await page.reload();
  const gone = panel.locator(".trash-item", { hasText: `Borrar para siempre ${stamp}` });
  assert.match(await gone.innerText(), new RegExp(`estaba en «Facultad ${stamp} › Cálculos matemáticos»`));
  await gone.getByRole("button", { name: "Eliminar para siempre" }).click();
  await page.getByRole("dialog", { name: "¿Eliminar para siempre?" }).getByRole("button", { name: "Eliminar para siempre" }).click();
  await gone.waitFor({ state: "detached" });
  const res = await fetch(`${BASE}/api/documents/${doc.id}`, { headers: H });
  assert.equal(res.status, 404);

  // «Vaciar sola»: on, the date it goes shows; the delete message says so.
  const doc2 = await api<{ id: string }>(`/api/folders/${calculos}/documents`, { method: "POST", json: { title: `Se va sola ${stamp}` } });
  await api(`/api/documents/${doc2.id}`, { method: "DELETE" });
  await page.reload();
  await sw.check();
  await page.locator(".toast", { hasText: "se va a vaciar sola" }).waitFor();
  assert.match(await panel.locator(".trash-item", { hasText: `Se va sola ${stamp}` }).innerText(), /se borra /);
  assert.equal((await api<{ trashAutoEmpty: boolean }>("/api/session")).trashAutoEmpty, true);
  await page.context().close();
});

test("dragging a document onto a folder moves it there; «Deshacer» puts it back in its place", async () => {
  const parent = (await api<{ id: string }>("/api/folders", { method: "POST", json: { name: `Arrastre ${stamp}` } })).id;
  const sub = (await api<{ id: string }>("/api/folders", { method: "POST", json: { name: "Adentro", parentId: parent } })).id;
  await api("/api/folders", { method: "POST", json: { name: "Otra", parentId: parent } });
  for (const t of ["Uno", "Dos", "Tres"]) await api(`/api/folders/${parent}/documents`, { method: "POST", json: { title: t } });
  const titles = async (folder: string) => (await api<{ documents: { title: string }[] }>(`/api/folders/${folder}/documents`)).documents.map((d) => d.title);
  const page = await newPage();
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto(`${BASE}/carpeta/${parent}`);
  const card = (t: string) => page.locator("[data-testid=doc-card]", { hasText: t });
  const folder = (t: string) => page.getByTestId("subfolders").locator("[data-testid=folder-card]", { hasText: t });

  // Over the folder it is marked; dropped, it goes in.
  await card("Dos").hover();
  await page.mouse.down();
  await folder("Adentro").hover();
  await folder("Adentro").hover({ position: { x: 40, y: 60 } });
  await page.locator('[data-testid=folder-card][data-drop-into="true"]', { hasText: "Adentro" }).waitFor();
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.mouse.up();
  await card("Dos").waitFor({ state: "detached" });
  const toast = page.locator(".toast", { hasText: "“Dos” se movió a “" });
  await toast.waitFor();
  assert.deepEqual(await titles(sub), ["Dos"]);
  await page.locator("[data-testid=folder-card]", { hasText: "Adentro" }).getByText("1 documento").waitFor();
  assert.equal(await page.locator("[data-drop-into], [data-drop], [data-dragging]").count(), 0, "no marks left");

  await toast.getByRole("button", { name: "Deshacer" }).click();
  await card("Dos").waitFor();
  assert.deepEqual(await titles(parent), ["Uno", "Dos", "Tres"]);

  // Reordering still works, for documents and for folders (a folder is never put into another).
  await card("Tres").dragTo(card("Uno"), { targetPosition: { x: 10, y: 60 } });
  await page.waitForFunction(() => document.querySelector("[data-testid=doc-card]")?.textContent?.includes("Tres"));
  assert.deepEqual(await titles(parent), ["Tres", "Uno", "Dos"]);
  await folder("Otra").dragTo(folder("Adentro"), { targetPosition: { x: 10, y: 60 } });
  await page.waitForFunction(() => document.querySelector("[data-testid=folder-card]")?.textContent?.includes("Otra"));

  // Also when they are ordered by name, and back up through «Inicio / Arrastre / Adentro».
  await page.getByRole("combobox", { name: "Ordenar carpetas y documentos" }).selectOption("name");
  await page.waitForFunction(() => document.querySelector("[data-testid=doc-card]")?.textContent?.includes("Dos"));
  await card("Uno").dragTo(folder("Adentro"));
  await page.locator(".toast", { hasText: "“Uno” se movió a “" }).waitFor();
  assert.equal(await card("Uno").count(), 0);
  assert.deepEqual(await titles(sub), ["Uno"]);
  await folder("Adentro").locator(".card__open").click();
  await page.waitForURL(`${BASE}/carpeta/${sub}`);
  await card("Uno").dragTo(page.getByRole("navigation", { name: "Dónde estás" }).getByRole("link", { name: `Arrastre ${stamp}` }));
  await page.locator(".toast", { hasText: `“Uno” se movió a “Arrastre ${stamp}”` }).waitFor();
  assert.equal(await card("Uno").count(), 0);
  assert.deepEqual(await titles(sub), []);
  assert.deepEqual((await titles(parent)).sort(), ["Dos", "Tres", "Uno"]);
  assert.deepEqual(problems, []);
  await page.context().close();
});
