/**
 * API tests against a running server in local storage mode:
 *   STORAGE_MODE=local ALLOW_LOCAL_MODE=1 npm start   (or npm run dev)
 *   BASE_URL=http://localhost:3000 npm run test:e2e
 * They exercise the real endpoints and the real storage code (LocalStorage implements the same
 * contract as Google Drive).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, strFromU8, zipSync, strToU8 } from "fflate";

const BASE = process.env.BASE_URL ?? "http://localhost:3000";
const MODE = process.env.EXPECT_MODE ?? "local";
const SESSION = process.env.SESSION_TOKEN;
const ORIGIN: Record<string, string> = { Origin: new URL(BASE).origin, ...(SESSION ? { Cookie: `ws_session=${SESSION}` } : {}) };

type Init = Omit<RequestInit, "body"> & { json?: unknown; body?: any };
async function call(path: string, init: Init = {}) {
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(ORIGIN)) headers.set(k, v);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(init.json);
  }
  return fetch(`${BASE}${path}`, { ...init, headers, body });
}
async function ok<T = any>(path: string, init: Init = {}): Promise<T> {
  const res = await call(path, init);
  const text = await res.text();
  assert.ok(res.ok, `${init.method ?? "GET"} ${path} → ${res.status} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

function docxWith(text: string): Uint8Array {
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return zipSync({
    "[Content_Types].xml": strToU8(`<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
    "_rels/.rels": strToU8(`<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`),
    "word/document.xml": strToU8(`<?xml version="1.0"?><w:document ${W}><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
  });
}

const PNG_1x1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("session and storage mode", async () => {
  const s = await ok("/api/session");
  assert.equal(s.storageMode, MODE);
  assert.ok(s.user.id);
});

test("cross-origin writes are refused", async () => {
  const res = await fetch(`${BASE}/api/folders`, { method: "POST", headers: { ...ORIGIN, "Content-Type": "application/json", Origin: "https://evil.example" }, body: '{"name":"x"}' });
  assert.equal(res.status, 403);
  if (MODE !== "local") {
    const anon = await fetch(`${BASE}/api/folders`, { headers: { Origin: ORIGIN.Origin } });
    assert.equal(anon.status, 401, "no session, no data");
    const forged = await fetch(`${BASE}/api/folders`, { headers: { Cookie: "ws_session=forged-token" } });
    assert.equal(forged.status, 401);
  }
});

test("folders: create, rename, reorder, sort, delete", async () => {
  const a = await ok("/api/folders", { method: "POST", json: { name: "T Alfa" } });
  const b = await ok("/api/folders", { method: "POST", json: { name: "T Beta" } });
  const renamed = await ok(`/api/folders/${a.id}`, { method: "PATCH", json: { name: "T Zeta" } });
  assert.equal(renamed.name, "T Zeta");
  const empty = await call("/api/folders", { method: "POST", json: { name: "   " } });
  assert.equal(empty.status, 400);
  const all = (await ok("/api/folders?sort=manual")).folders.map((f: any) => f.id);
  const reordered = [b.id, a.id, ...all.filter((id: string) => id !== a.id && id !== b.id)];
  await ok("/api/folders/reorder", { method: "POST", json: { ids: reordered } });
  const after = (await ok("/api/folders")).folders.map((f: any) => f.id);
  assert.deepEqual(after.slice(0, 2), [b.id, a.id]);
  const byName = (await ok("/api/folders?sort=name")).folders.map((f: any) => f.name);
  assert.deepEqual([...byName].sort((x: string, y: string) => x.localeCompare(y, undefined, { sensitivity: "base" })), byName);
  await ok("/api/folders?sort=manual");
  await ok(`/api/folders/${a.id}`, { method: "DELETE" });
  await ok(`/api/folders/${b.id}`, { method: "DELETE" });
  assert.equal((await call(`/api/folders/${a.id}`)).status, 404);
});

test("documents: blank docx, save with versions, conflict, copy, export, history, restore", async () => {
  const folder = await ok("/api/folders", { method: "POST", json: { name: "T Docs" } });
  const doc = await ok(`/api/folders/${folder.id}/documents`, { method: "POST", json: { title: "Informe" } });
  assert.equal(doc.fileName, "Informe.docx");
  assert.equal(doc.editable, true);
  assert.equal(doc.contentVersion, 1);

  const res = await call(`/api/documents/${doc.id}/content`);
  assert.equal(res.headers.get("x-content-version"), "1");
  const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
  assert.ok(files["word/document.xml"], "blank docx has a main part");

  const v2 = await ok(`/api/documents/${doc.id}/content?baseVersion=1&fileName=Informe.docx&session=sessionAAAA`, { method: "PUT", body: docxWith("versión dos") });
  assert.equal(v2.contentVersion, 2);
  const stale = await call(`/api/documents/${doc.id}/content?baseVersion=1&fileName=Informe.docx`, { method: "PUT", body: docxWith("vieja") });
  assert.equal(stale.status, 409, "a save based on an older version is refused");
  const body = await stale.json();
  assert.equal(body.reason, "version");

  const copy = await ok(`/api/documents/${doc.id}/conflict-copy?fileName=Informe.docx`, { method: "POST", body: docxWith("mi trabajo") });
  assert.match(copy.title, /Informe \(copia en conflicto/);
  assert.equal(copy.folderId, folder.id);

  const saved = unzipSync(new Uint8Array(await (await call(`/api/documents/${doc.id}/content`)).arrayBuffer()));
  assert.match(strFromU8(saved["word/document.xml"]), /versión dos/, "the newer version was not overwritten");

  const pdf1 = await ok(`/api/documents/${doc.id}/export?fileName=Informe.pdf`, { method: "POST", body: Buffer.from("%PDF-1.7\n1") });
  const pdf2 = await ok(`/api/documents/${doc.id}/export?fileName=Informe.pdf`, { method: "POST", body: Buffer.from("%PDF-1.7\n2") });
  assert.equal(pdf1.id, pdf2.id, "a second export of the same name replaces the first");
  assert.equal(pdf2.editable, false);

  const revs = (await ok(`/api/documents/${doc.id}/revisions`)).revisions;
  assert.ok(revs.length >= 2);
  assert.ok(revs.some((r: any) => r.keepForever), "the pre-edit version is kept for good");
  const oldest = revs[revs.length - 1];
  const restored = await ok(`/api/documents/${doc.id}/revisions/${oldest.id}`, { method: "POST" });
  assert.equal(restored.contentVersion, 3);
  const now = unzipSync(new Uint8Array(await (await call(`/api/documents/${doc.id}/content`)).arrayBuffer()));
  assert.doesNotMatch(strFromU8(now["word/document.xml"]), /versión dos/);

  const list = (await ok(`/api/folders/${folder.id}/documents`)).documents;
  assert.equal(list.length, 3);
  await ok(`/api/folders/${folder.id}`, { method: "DELETE" });
});

test("documents: upload, formats, rename keeps extension, move, recent, search, delete", async () => {
  const f1 = await ok("/api/folders", { method: "POST", json: { name: "T Origen" } });
  const f2 = await ok("/api/folders", { method: "POST", json: { name: "T Destino" } });
  const up = (name: string, bytes: Uint8Array | Buffer) =>
    call(`/api/folders/${f1.id}/upload`, { method: "POST", headers: { "X-File-Name": encodeURIComponent(name), "Content-Type": "application/octet-stream" }, body: bytes });
  const txt = await (await up("notas ñandú.txt", Buffer.from("hola mundo"))).json();
  assert.equal(txt.ext, "txt");
  assert.equal(txt.keepsFormatting, false);
  const pdf = await (await up("manual.pdf", Buffer.from("%PDF-1.4"))).json();
  assert.equal(pdf.editable, false);
  assert.equal((await up("virus.exe", Buffer.from("MZ"))).status, 400);
  assert.equal((await up("vacio.docx", Buffer.alloc(0))).status, 400);

  const renamed = await ok(`/api/documents/${txt.id}`, { method: "PATCH", json: { title: "Apuntes.txt" } });
  assert.equal(renamed.fileName, "Apuntes.txt");

  const moved = await ok(`/api/documents/${txt.id}`, { method: "PATCH", json: { folderId: f2.id } });
  assert.equal(moved.folderId, f2.id);
  assert.equal((await ok(`/api/folders/${f1.id}/documents`)).documents.length, 1);

  await ok(`/api/documents/${txt.id}/editing`, { method: "POST", json: { session: "sessionBBBB", label: "test", takeOver: false } });
  const recent = (await ok("/api/recent")).documents;
  assert.equal(recent[0].id, txt.id, "an opened document comes first in Recientes");
  assert.equal(recent.filter((d: any) => d.id === txt.id).length, 1, "recents are references, not copies");

  const found = await ok(`/api/search?q=${encodeURIComponent("apunt")}`);
  assert.ok(found.documents.some((d: any) => d.id === txt.id));
  const content = await ok(`/api/search?q=${encodeURIComponent("hola mundo")}&content=1`);
  if (MODE === "local") assert.equal(content.contentSearch, "unavailable");
  else {
    assert.equal(content.contentSearch, "done");
    assert.ok(content.documents.some((d: any) => d.id === txt.id), "found by content through Drive's full-text search");
  }

  await ok(`/api/documents/${pdf.id}`, { method: "DELETE" });
  assert.equal((await call(`/api/documents/${pdf.id}`)).status, 404);
  await ok(`/api/folders/${f1.id}`, { method: "DELETE" });
  await ok(`/api/folders/${f2.id}`, { method: "DELETE" });
});

test("covers: image accepted and served, non-images refused, removal", async () => {
  const f = await ok("/api/folders", { method: "POST", json: { name: "T Portadas" } });
  await ok(`/api/folders/${f.id}/cover`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: PNG_1x1 });
  const got = await call(`/api/folders/${f.id}/cover`);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await got.arrayBuffer()), PNG_1x1);
  const etag = got.headers.get("etag")!;
  assert.equal((await call(`/api/folders/${f.id}/cover`, { headers: { "If-None-Match": etag } })).status, 304);
  const fake = await call(`/api/folders/${f.id}/cover`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: Buffer.from("not an image at all") });
  assert.equal(fake.status, 400);
  const svg = await call(`/api/folders/${f.id}/cover`, { method: "PUT", headers: { "Content-Type": "image/svg+xml" }, body: Buffer.from("<svg/>") });
  assert.equal(svg.status, 400, "SVG covers are refused (they could carry scripts)");
  const doc = await ok(`/api/folders/${f.id}/documents`, { method: "POST", json: { title: "Con portada" } });
  const before = (await call(`/api/documents/${doc.id}/content`)).headers.get("x-content-version");
  await ok(`/api/documents/${doc.id}/cover`, { method: "PUT", headers: { "Content-Type": "image/png" }, body: PNG_1x1 });
  const after = (await call(`/api/documents/${doc.id}/content`)).headers.get("x-content-version");
  assert.equal(before, after, "changing a cover never changes the document's content");
  await ok(`/api/folders/${f.id}/cover`, { method: "DELETE" });
  assert.equal((await call(`/api/folders/${f.id}/cover`)).status, 404);
  await ok(`/api/folders/${f.id}`, { method: "DELETE" });
});

test("editing sessions: second session is warned, take-over is reported", async () => {
  const f = await ok("/api/folders", { method: "POST", json: { name: "T Sesiones" } });
  const doc = await ok(`/api/folders/${f.id}/documents`, { method: "POST", json: { title: "Compartido" } });
  const a = await ok(`/api/documents/${doc.id}/editing`, { method: "POST", json: { session: "sessionAAAA1", label: "Chrome en Windows" } });
  assert.equal(a.otherEditor, null);
  const b = await ok(`/api/documents/${doc.id}/editing`, { method: "POST", json: { session: "sessionBBBB1", label: "Firefox en Linux" } });
  assert.equal(b.otherEditor.label, "Chrome en Windows");
  await ok(`/api/documents/${doc.id}/editing`, { method: "POST", json: { session: "sessionBBBB1", label: "Firefox en Linux", takeOver: true } });
  const beatA = await ok(`/api/documents/${doc.id}/editing`, { method: "PUT", json: { session: "sessionAAAA1" } });
  assert.equal(beatA.takenOver, true);
  assert.equal(beatA.label, "Firefox en Linux");
  await ok(`/api/documents/${doc.id}/editing`, { method: "DELETE", json: { session: "sessionBBBB1" } });
  await ok(`/api/folders/${f.id}`, { method: "DELETE" });
});

test("gmail: sends the document as an attachment (Drive mode)", { skip: MODE === "local" }, async () => {
  const f = await ok("/api/folders", { method: "POST", json: { name: "T Correo" } });
  const doc = await ok(`/api/folders/${f.id}/documents`, { method: "POST", json: { title: "Para enviar ñ" } });
  assert.equal((await call(`/api/documents/${doc.id}/email`, { method: "POST", json: { to: "no es un correo" } })).status, 400);
  const sent = await ok(`/api/documents/${doc.id}/email`, { method: "POST", json: { to: "profe@example.com, otro@example.com", subject: "Trabajo práctico", message: "Hola, adjunto." } });
  assert.deepEqual(sent.to, ["profe@example.com", "otro@example.com"]);
  if (process.env.FAKE_GOOGLE) {
    const stats = await (await fetch(`${process.env.FAKE_GOOGLE}/__stats`)).json();
    assert.match(stats.lastMail, /^To: profe@example.com, otro@example.com/m);
    assert.match(stats.lastMail, /Subject: =\?UTF-8\?B\?/);
    assert.match(stats.lastMail, /Content-Disposition: attachment; filename="=\?UTF-8\?B\?/);
  }
  await ok(`/api/folders/${f.id}`, { method: "DELETE" });
});

test("bad input is rejected cleanly", async () => {
  assert.equal((await call("/api/documents/nope/content")).status, 404);
  assert.equal((await call("/api/folders", { method: "POST", body: "{not json", headers: { "Content-Type": "application/json" } })).status, 400);
  assert.equal((await call("/api/documents/x/editing", { method: "POST", json: { session: "../../etc" } })).status, 400);
});
