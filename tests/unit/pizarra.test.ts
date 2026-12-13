/**
 * 0.4.9 · Pizarras: the file (Excalidraw's JSON scene), the check that refuses what isn't one, and
 * the server side (a new pizarra, saving, reading back, uploads, refusing a broken file or a change
 * of format).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "miiseik-pizarra-"));
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MIISEIK_DOCUMENTOS = docsRoot;
delete process.env.MI_ESPACIO_ESCRITORIO;
delete process.env.SUPABASE_URL;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { strToU8 } from "fflate";
import { MAX_PIZARRA_BYTES, blankPizarra, blankPizarraBytes, packPizarra, parsePizarra, pizarraIsEmpty, type PizarraScene } from "../../src/shared/pizarra";
import { docKind, isEmptyDocument, mimeFor } from "../../src/server/formats";

function sample(): PizarraScene {
  const scene = blankPizarra();
  scene.elements = [
    { id: "r1", type: "rectangle", x: 10, y: 10, width: 100, height: 50, version: 3, isDeleted: false },
    { id: "eq1", type: "image", x: 0, y: 120, width: 200, height: 60, fileId: "f1", status: "saved", customData: { kind: "ecuacion", latex: "a^2+b^2=c^2", size: "m", baseWidth: 200 } },
  ];
  scene.files = { f1: { id: "f1", mimeType: "image/svg+xml", dataURL: "data:image/svg+xml;base64,PHN2Zy8+", created: 1 } };
  return scene;
}

test("a new pizarra: an Excalidraw scene with nothing on it", () => {
  const scene = parsePizarra(blankPizarraBytes());
  assert.equal(scene.type, "excalidraw");
  assert.deepEqual(scene.elements, []);
  assert.equal(scene.appState.viewBackgroundColor, "#ffffff");
  assert.equal(pizarraIsEmpty(blankPizarraBytes()), true);
});

test("reading back keeps the drawing, the pictures and an equation's LaTeX; everything deleted counts as empty", () => {
  const back = parsePizarra(packPizarra(sample()));
  assert.equal(back.elements.length, 2);
  assert.deepEqual((back.elements[1].customData as { latex: string }).latex, "a^2+b^2=c^2");
  assert.ok(back.files.f1);
  assert.equal(pizarraIsEmpty(packPizarra(sample())), false);
  const erased = sample();
  erased.elements = erased.elements.map((e) => ({ ...e, isDeleted: true }));
  assert.equal(pizarraIsEmpty(packPizarra(erased)), true);
  // A file from excalidraw.com (another source, no files) opens too.
  const outside = parsePizarra(strToU8(JSON.stringify({ type: "excalidraw", version: 2, source: "https://excalidraw.com", elements: [{ id: "a", type: "ellipse" }], appState: {} })));
  assert.deepEqual(outside.files, {});
});

test("what isn't a pizarra is refused with a clear message", () => {
  assert.throws(() => parsePizarra(strToU8("no es json")), /dañada/);
  assert.throws(() => parsePizarra(strToU8(JSON.stringify({ type: "otra-cosa", elements: [] }))), /no es una pizarra/);
  assert.throws(() => parsePizarra(strToU8(JSON.stringify({ type: "excalidraw", elements: [{ type: "rectangle" }] }))), /elemento/);
  assert.throws(() => parsePizarra(strToU8(JSON.stringify({ type: "excalidraw", elements: [], files: [] }))), /imágenes/);
  assert.throws(() => parsePizarra(new Uint8Array(MAX_PIZARRA_BYTES + 1)), /demasiado grande/);
  assert.equal(pizarraIsEmpty(strToU8("roto")), false, "unreadable is not «empty»");
});

test("formats: .pizarra is its own kind, and an emptied one keeps the version before", () => {
  assert.equal(docKind("pizarra"), "pizarra");
  assert.equal(mimeFor("pizarra"), "application/vnd.miiseik.pizarra+json");
  assert.equal(isEmptyDocument(Buffer.from(blankPizarraBytes()), "pizarra"), true);
  assert.equal(isEmptyDocument(Buffer.from(packPizarra(sample())), "pizarra"), false);
});

test("server: a new pizarra, saved, read back, uploaded; broken files and format changes refused", async () => {
  const { upsertUser } = await import("../../src/server/session");
  const { markProfileSetup } = await import("../../src/server/profile");
  const ana = upsertUser("ana@example.com", "Ana", null);
  markProfileSetup(ana);
  const ws = await import("../../src/server/workspace");
  const folder = await ws.createFolder(ana, "Física");
  const pz = await ws.createBlankDocument(ana, folder.id, "Cómo funciona un motor", "pizarra");
  assert.equal(pz.ext, "pizarra");
  assert.equal(pz.kind, "pizarra");
  assert.equal(pz.editable, false, "WordCraft doesn't open it");
  assert.equal(pz.fileName, "Cómo funciona un motor.pizarra");
  assert.deepEqual(parsePizarra(new Uint8Array((await ws.documentContent(ana, pz.id)).bytes)).elements, []);

  const bytes = Buffer.from(packPizarra(sample()));
  const saved = await ws.saveContent(ana, pz.id, bytes, { baseVersion: pz.contentVersion, fileName: "Cómo funciona un motor.pizarra", editorSession: "s1" });
  assert.equal(saved.contentVersion, pz.contentVersion + 1);
  const back = parsePizarra(new Uint8Array((await ws.documentContent(ana, pz.id)).bytes));
  assert.equal(back.elements.length, 2);

  await assert.rejects(ws.saveContent(ana, pz.id, Buffer.from("{roto"), { baseVersion: saved.contentVersion }), (e: any) => e.status === 400);
  await assert.rejects(
    ws.saveContent(ana, pz.id, Buffer.from("texto"), { baseVersion: saved.contentVersion, fileName: "Cómo funciona un motor.txt" }),
    (e: any) => e.status === 400,
    "a pizarra can't become another format",
  );
  await assert.rejects(ws.saveContent(ana, pz.id, bytes, { baseVersion: pz.contentVersion }), (e: any) => e.status === 409, "an old version is a conflict");
  await assert.rejects(ws.uploadDocument(ana, folder.id, "Trucha.pizarra", Buffer.from('{"type":"nada"}')), (e: any) => e.status === 400);
  const uploaded = await ws.uploadDocument(ana, folder.id, "Copia.pizarra", bytes);
  assert.equal(uploaded.kind, "pizarra");
  assert.deepEqual(ws.listDocuments(ana, folder.id, "manual").map((d) => [d.fileName, d.kind]).sort(), [
    ["Copia.pizarra", "pizarra"],
    ["Cómo funciona un motor.pizarra", "pizarra"],
  ]);
});
