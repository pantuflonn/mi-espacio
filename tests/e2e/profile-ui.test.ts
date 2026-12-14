/**
 * The new pages in a real browser (headless Chrome), against the accounts test server
 * (tests/start-accounts-env.sh, fresh data): sign-in page, profile as in the sketch, Conexiones,
 * «Dónde se guarda…», and Favoritos: a cover opens the reading view (WordCraft for reading,
 * protected), where others comment without changing the document.
 *   BASE_URL=http://localhost:3400 CHROME_PATH=… node --import tsx --test --test-concurrency=1 tests/e2e/profile-ui.test.ts
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import { strFromU8, unzipSync } from "fflate";

const BASE = process.env.BASE_URL ?? "http://localhost:3400";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";
const SHOTS = process.env.SHOTS_DIR;
const ORIGIN = new URL(BASE).origin;

let browser: Browser;
const jars: Record<string, string> = {};
const ids: Record<string, string> = {};
let docA = "";
let docB = "";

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

async function pageAs(who: string, width = 1280): Promise<{ page: Page; messages: string[]; writes: string[] }> {
  const ctx = await browser.newContext({ viewport: { width, height: 820 }, locale: "es-AR" });
  await ctx.addCookies([{ name: "ws_session", value: jars[who], domain: "localhost", path: "/" }]);
  const page = await ctx.newPage();
  const messages: string[] = [];
  const writes: string[] = [];
  await page.exposeFunction("__wcLog", (s: string) => messages.push(s));
  await page.addInitScript(() => {
    const dispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (ev: Event) {
      if (ev instanceof CustomEvent && ev.type.startsWith("wordcraft:")) (window as any).__wcLog(`${ev.type}|${JSON.stringify(ev.detail && typeof ev.detail === "object" ? { ...ev.detail, bytes: undefined } : ev.detail)}`);
      return dispatch.call(this, ev);
    };
  });
  page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().startsWith(BASE)) writes.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  return { page, messages, writes };
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}

async function plainText(who: string, docId: string): Promise<string> {
  const res = await fetch(`${BASE}/api/documents/${docId}/content`, { headers: { Cookie: `ws_session=${jars[who]}` } });
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  return [...strFromU8(files["word/document.xml"]).matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("");
}

before(async () => {
  browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
  for (const who of ["ana", "carla"]) {
    jars[who] = await login(who);
    ids[who] = (await api(who, "/api/account")).id;
  }
  const folder = await api("ana", "/api/folders", { method: "POST", json: { name: "Cuentos" } });
  docA = (await api("ana", `/api/folders/${folder.id}/documents`, { method: "POST", json: { title: "Violet Evergarden" } })).id;
  // `setup: true`: the first-time profile form (ProfileSetup, since 14-nov) is already done for both.
  await api("ana", "/api/profile", { method: "PATCH", json: { name: "Ana", bio: "Escribo historias.", setup: true } });
  await api("carla", "/api/profile", { method: "PATCH", json: { name: "Carla", setup: true } });
  // A document with text (fixture), to comment on a fragment.
  const fs = await import("node:fs");
  const bytes = fs.readFileSync(path.join(import.meta.dirname, "..", "fixtures", "informe.docx"));
  docB = (await api("ana", `/api/folders/${folder.id}/upload`, { method: "POST", headers: { "Content-Type": "application/octet-stream", "X-File-Name": "informe.docx" }, body: bytes })).id;
  await api("ana", "/api/profile/showcase", { method: "PUT", json: { ids: [docA, docB] } });
});

after(async () => {
  await browser?.close();
});

test("sign-in page offers «Continuar con Google»", async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/carpeta/x`);
  assert.match(page.url(), /\/login/);
  await page.getByRole("link", { name: "Continuar con Google" }).waitFor();
  assert.match(await page.locator(".login__box").innerText(), /no da acceso a tu Drive/);
  await shot(page, "login");
  await ctx.close();
});

test("profile: photo, name, bio and linked accounts only; the account is in Ajustes", async () => {
  const { page } = await pageAs("ana");
  await page.goto(`${BASE}/perfil`);
  await page.locator(".pp-name", { hasText: "Ana" }).waitFor();
  assert.equal(await page.locator(".pp-bio").innerText(), "Escribo historias.");
  assert.equal(await page.locator(".pp-counts").count(), 0, "no followers on the profile");
  assert.equal(await page.locator(".showcase").count(), 0, "no showcase on the profile");
  assert.equal(await page.getByRole("link", { name: "Conectar Steam o Discord" }).count(), 0, "only linked accounts");
  for (const h of ["Cuenta", "Apariencia", "Documentos", "Seguridad", "Servicios conectados"]) {
    assert.equal(await page.getByRole("heading", { name: h, exact: true }).count(), 0, `${h} is not on the profile`);
  }
  // Edit name and bio in place.
  await page.getByRole("button", { name: "Editar perfil" }).click();
  await page.getByLabel("Bio").fill("Escribo historias y cartas.");
  await page.getByRole("button", { name: "Guardar" }).click();
  await page.locator(".pp-bio", { hasText: "cartas" }).waitFor();
  await shot(page, "perfil-propio");
  // Account, preferences, security and services live in Ajustes.
  // (0.3.5: Ajustes is a window over the page, one section at a time.)
  await page.goto(`${BASE}/ajustes`);
  const ajustes = page.getByTestId("ajustes");
  await ajustes.waitFor();
  const sections = await ajustes.locator(".set-nav button").allInnerTexts();
  for (const h of ["Cuenta", "Privacidad", "Seguridad", "Apariencia", "Documentos", "Conexiones"]) assert.ok(sections.includes(h), `${h} in Ajustes (${sections.join(", ")})`);
  assert.match(await ajustes.locator(".facts").innerText(), /ana@example\.com[\s\S]*Google/);
  await ajustes.getByRole("button", { name: "Seguridad" }).click();
  await ajustes.locator(".list li", { hasText: "esta sesión" }).waitFor();
  await shot(page, "ajustes");
  await page.context().close();
});

test("someone else's profile: photo, name and bio, nothing private", async () => {
  const { page } = await pageAs("carla");
  await page.goto(`${BASE}/perfil/${ids.ana}`);
  await page.locator(".pp-name", { hasText: "Ana" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Cuenta", exact: true }).count(), 0, "no account data of others");
  assert.equal((await page.content()).includes("ana@example.com"), false);
  assert.equal(await page.getByRole("button", { name: "Editar perfil" }).count(), 0, "visitors can't edit");
  await shot(page, "perfil-ajeno");
  await page.context().close();
});

test("Favoritos: the cover opens the reading view; nothing can be changed or saved; comments stay apart", async () => {
  const before = await plainText("ana", docB);
  const { page, writes } = await pageAs("carla");
  await page.goto(`${BASE}/perfil/${ids.ana}`);
  // The profile arrives after the page («Cargando…»): wait for it before counting the favorites.
  await page.locator(".pp-name", { hasText: "Ana" }).waitFor();
  assert.equal(await page.getByTestId("favorite").count(), 2);
  await page.getByRole("link", { name: "Leer «informe»" }).click();
  await page.waitForURL(/\/leer\//);
  await page.getByTestId("readonly-status").waitFor();
  await page.locator(".reader-frame").waitFor({ state: "visible", timeout: 180_000 });
  const run = (command: string, params: Record<string, unknown> = {}) =>
    page.evaluate(
      async ([c, p]) => {
        const w = (document.querySelector(".reader-frame") as HTMLIFrameElement).contentWindow as any;
        try {
          return { ok: true, result: await w.wordcraft.execute(c, p) };
        } catch (e) {
          return { ok: false, error: String((e as Error).message ?? e) };
        }
      },
      [command, params] as const,
    );
  // Locked by WordCraft itself: comments only.
  assert.equal(((await run("review.restrict")) as any).result.protection, "comments");
  assert.equal((await run("text.insert", { text: "ESCRITO POR CARLA" })).ok, false, "typing is refused by the engine");
  assert.equal((await run("format.bold")).ok, false);
  // Typing and Ctrl+S on the page change nothing and send nothing.
  const box = (await page.locator(".reader-frame").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.4);
  await page.keyboard.type("ESCRITO POR CARLA", { delay: 20 });
  await page.keyboard.press("Control+S");
  await page.waitForTimeout(3000);
  assert.equal(writes.filter((w) => w.startsWith("PUT /api/documents") || w.startsWith("POST /api/folders") || w.includes("/export")).length, 0, `nothing written: ${writes.join(", ")}`);

  // A comment on a fragment: select it in the page, write in the panel.
  assert.equal((await run("select.text", { text: "Resultados" })).ok, true);
  await page.getByLabel("Nuevo comentario").click();
  await page.locator(".cmt-new__about", { hasText: "Resultados" }).waitFor();
  await page.getByLabel("Nuevo comentario").fill("¿Se repitió el ensayo?");
  await page.getByRole("button", { name: "Comentar", exact: true }).click();
  await page.getByTestId("comment").filter({ hasText: "¿Se repitió el ensayo?" }).waitFor();
  const stored = await api("carla", `/api/favorites/${ids.ana}/${docB}/comments`);
  const c = stored.comments.find((x: any) => x.body === "¿Se repitió el ensayo?");
  assert.equal(c.author.name, "Carla");
  assert.equal(c.anchor.quote, "Resultados");
  // Ana answers from her own reading view (and sees who wrote what, and when).
  await api("ana", `/api/favorites/${ids.ana}/${docB}/comments`, { method: "POST", json: { body: "Sí, dos veces.", parentId: c.id } });
  await shot(page, "leer-favorito");
  assert.equal(await plainText("ana", docB), before, "the document is unchanged");
  assert.equal((await api("ana", `/api/documents/${docB}`)).contentVersion, 1);
  await page.context().close();
});

test("Esc in the reading view keeps it a reading view (Focus: no ribbon, nothing offered to edit)", async () => {
  const { page } = await pageAs("carla");
  await page.goto(`${BASE}/perfil/${ids.ana}/leer/${docB}`);
  await page.getByTestId("readonly-status").waitFor();
  await page.locator(".reader-frame").waitFor({ state: "visible", timeout: 180_000 });
  const inspect = () =>
    page.evaluate(async () => {
      const w = (document.querySelector(".reader-frame") as HTMLIFrameElement).contentWindow as any;
      return w.wordcraft.request("ui.inspect", {});
    });
  // What the view says about Focus, the ribbon and the bars (whatever WordCraft names them).
  const view = (x: unknown): string[] => {
    const out: string[] = [];
    const walk = (v: unknown, at: string) => {
      if (v && typeof v === "object") for (const [k, val] of Object.entries(v)) walk(val, at ? `${at}.${k}` : k);
      else if (/focus|ribbon|tabs|statusbar|status_bar|chrome/i.test(at)) out.push(`${at}=${JSON.stringify(v)}`);
    };
    walk(x, "");
    return out.sort();
  };
  await page.waitForTimeout(1500);
  const before = view(await inspect());
  const box = (await page.locator(".reader-frame").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.4);
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
  const after = view(await inspect());
  console.log(`# vista antes: ${before.join(" ")}\n# vista después: ${after.join(" ")}`);
  assert.ok(before.length > 0, "WordCraft says how the view is");
  assert.deepEqual(after, before, "Esc changed nothing in the view");
  await shot(page, "leer-despues-de-esc");
  await page.context().close();
});

test("reading a favorite leaves the editor alone: «Editar mi documento» opens it editable", async () => {
  const { page, messages } = await pageAs("ana");
  await page.goto(`${BASE}/perfil/${ids.ana}/leer/${docA}`);
  await page.getByText("así lo ven los demás").waitFor();
  await page.locator(".reader-frame").waitFor({ state: "visible", timeout: 180_000 });
  await page.getByRole("link", { name: "Editar mi documento" }).click();
  await page.waitForURL(/\/documento\//);
  await page.locator("[data-testid=save-status]", { hasText: "Guardado" }).waitFor({ timeout: 180_000 });
  await page.waitForTimeout(2500);
  assert.equal(await page.locator(".reader-frame").count(), 0, "the reader is gone");
  const box = (await page.locator(".editor-host").boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.6);
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" TEXTO DE ANA", { delay: 20 });
  const deadline = Date.now() + 30_000;
  while (!(await plainText("ana", docA)).includes("TEXTO DE ANA") && Date.now() < deadline) await page.waitForTimeout(500);
  assert.match(await plainText("ana", docA), /TEXTO DE ANA/);
  assert.ok(messages.some((m) => m.startsWith("wordcraft:ready")), "the editor started");
  await page.context().close();
});

test("Conexiones: grouped services with their real state; «Próximamente» can't be connected", async () => {
  const { page } = await pageAs("ana");
  await page.goto(`${BASE}/conexiones`);
  for (const h of ["Google", "Microsoft", "Servicios personales"]) await page.getByRole("heading", { name: h, exact: true }).waitFor();
  const outlook = page.getByTestId("conn-outlook");
  assert.match(await outlook.innerText(), /Próximamente/);
  assert.equal(await outlook.getByRole("link", { name: "Conectar" }).count(), 0);
  assert.match(await page.getByTestId("conn-google-classroom").innerText(), /Próximamente/);
  assert.match(await page.getByTestId("conn-steam").innerText(), /No conectado/);
  assert.equal(await page.getByTestId("conn-steam").getByRole("link", { name: "Conectar" }).count(), 1);
  assert.match(await page.getByTestId("conn-google-drive").innerText(), /No conectado/);
  await shot(page, "conexiones");
  await page.context().close();
});

test("«Dónde se guarda…»: in the card menu; Drive options wait for the Drive connection", async () => {
  const { page } = await pageAs("carla");
  const folder = await api("carla", "/api/folders", { method: "POST", json: { name: "De Carla" } });
  await api("carla", `/api/folders/${folder.id}/documents`, { method: "POST", json: { title: "Notas" } });
  await page.goto(`${BASE}/carpeta/${folder.id}`);
  await page.locator("[data-testid=doc-card]").first().getByRole("button", { name: /Acciones/ }).click();
  await page.getByRole("menuitem", { name: "Dónde se guarda…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText("Esta PC (ahora)").waitFor();
  assert.equal(await dialog.getByLabel(/Solo Google Drive/).isDisabled(), true);
  assert.equal(await dialog.getByLabel(/PC y Google Drive/).isDisabled(), true);
  await dialog.getByRole("link", { name: "Conexiones" }).waitFor();
  await shot(page, "donde-se-guarda");
  await page.context().close();
});
