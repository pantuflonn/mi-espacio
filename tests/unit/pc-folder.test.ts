/**
 * «Miiseik documentos» (2-dic): each account's documents as ordinary files in Documentos ›
 * Miiseik documentos › <account> › <folder>, kept up to date both ways: what is done in the app
 * reaches the folder, and what is done in the folder (Word, the File Explorer) reaches the app.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "miiseik-documentos-"));
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MIISEIK_DOCUMENTOS = docsRoot;
delete process.env.MI_ESPACIO_ESCRITORIO;
delete process.env.SUPABASE_URL;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function setup() {
  const { upsertUser } = await import("../../src/server/session");
  const { markProfileSetup } = await import("../../src/server/profile");
  const { setUsername } = await import("../../src/server/social");
  const ana = upsertUser("ana@example.com", "Ana", null);
  setUsername(ana, "ana.p");
  markProfileSetup(ana);
  return ana;
}

const ls = (...p: string[]) => fs.readdirSync(path.join(docsRoot, ...p)).sort();

test("the app's folders and documents become ordinary files, one folder per account", async () => {
  const ana = await setup();
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const apuntes = await ws.createFolder(ana, "Apuntes: 2026");
  const clase = await ws.uploadDocument(ana, apuntes.id, "Clase 1.txt", Buffer.from("hola"));
  await ws.uploadDocument(ana, apuntes.id, "Clase 1.txt", Buffer.from("otra con el mismo nombre"));
  await pc.pcSettled();
  assert.deepEqual(ls(), ["ana.p"], "the account's folder, named after its @usuario");
  assert.deepEqual(ls("ana.p"), ["Apuntes- 2026"], "a name Windows accepts");
  assert.deepEqual(ls("ana.p", "Apuntes- 2026"), ["Clase 1 (2).txt", "Clase 1.txt"]);
  assert.equal(fs.readFileSync(path.join(docsRoot, "ana.p", "Apuntes- 2026", "Clase 1.txt"), "utf8"), "hola");
  assert.equal(pc.pcFolderPath(ana), path.join(docsRoot, "ana.p"));

  // Saving, renaming and moving in the app: the same in the folder.
  await ws.saveContent(ana, clase.id, Buffer.from("hola, versión 2"), { baseVersion: clase.contentVersion });
  await ws.renameDocument(ana, clase.id, "Clase uno");
  const otra = await ws.createFolder(ana, "Otra");
  await ws.moveDocument(ana, clase.id, otra.id);
  await pc.pcSettled();
  assert.deepEqual(ls("ana.p", "Otra"), ["Clase uno.txt"]);
  assert.equal(fs.readFileSync(path.join(docsRoot, "ana.p", "Otra", "Clase uno.txt"), "utf8"), "hola, versión 2");
  assert.deepEqual(ls("ana.p", "Apuntes- 2026"), ["Clase 1 (2).txt"]);

  // Renaming a folder renames it there; deleting goes to the folder's .papelera.
  await ws.renameFolder(ana, otra.id, "Materias");
  await pc.pcSettled();
  await wait(50);
  assert.deepEqual(ls("ana.p", "Materias"), ["Clase uno.txt"]);
  await ws.deleteDocument(ana, clase.id);
  await pc.pcSettled();
  await wait(50);
  assert.deepEqual(ls("ana.p", "Materias"), []);
  assert.deepEqual(ls("ana.p", ".papelera"), ["Clase uno.txt"], "nothing is lost: it can be taken back from there");
});

test("what changes in the folder reaches the app: edits, renames, moves, new files and folders", async () => {
  const { db } = await import("../../src/server/db");
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const ana = (await import("../../src/server/session")).plainUser(db().prepare("SELECT id, email, name, picture FROM users WHERE email = 'ana@example.com'").get() as never);
  const folder = await ws.createFolder(ana, "Cuentos");
  const doc = await ws.uploadDocument(ana, folder.id, "El faro.txt", Buffer.from("Había una vez"));
  await pc.pcSettled();
  const file = path.join(docsRoot, "ana.p", "Cuentos", "El faro.txt");

  // Edited with another program: opening it in the app brings that version (the earlier stays in the history).
  await wait(20);
  fs.writeFileSync(file, "Había una vez un faro");
  const opened = await ws.documentContent(ana, doc.id);
  assert.equal(opened.bytes.toString(), "Había una vez un faro");
  assert.equal(opened.doc.contentVersion, doc.contentVersion + 1);
  assert.ok((await ws.listRevisions(ana, doc.id)).length >= 1, "the earlier version is kept");
  await pc.pcSettled();
  assert.equal(fs.readFileSync(file, "utf8"), "Había una vez un faro", "and it isn't written over");

  // Renamed and moved in the File Explorer: the same document, renamed and moved.
  fs.mkdirSync(path.join(docsRoot, "ana.p", "Poemas"));
  fs.renameSync(file, path.join(docsRoot, "ana.p", "Poemas", "El faro viejo.txt"));
  // A file and a folder put there: they appear in the app.
  fs.writeFileSync(path.join(docsRoot, "ana.p", "Poemas", "Nuevo.md"), "# Un poema");
  fs.writeFileSync(path.join(docsRoot, "ana.p", "Poemas", "~$borrador.docx"), "temporal de Word");
  await pc.pcScan(ana);
  await pc.pcSettled();
  const poemas = ws.listFolders(ana, "manual").find((f) => f.name === "Poemas");
  assert.ok(poemas, "the folder made in the PC is in the app");
  const docs = ws.listDocuments(ana, poemas.id, "name");
  assert.deepEqual(docs.map((d) => d.fileName).sort(), ["El faro viejo.txt", "Nuevo.md"], "Word's temporary files aren't documents");
  assert.equal(docs.find((d) => d.title === "El faro viejo")?.id, doc.id, "the same document, not a copy");
  assert.deepEqual(ls("ana.p", "Poemas").sort(), ["El faro viejo.txt", "Nuevo.md", "~$borrador.docx"], "nothing written twice");
  assert.equal((await ws.documentContent(ana, docs.find((d) => d.title === "Nuevo")!.id)).bytes.toString(), "# Un poema");

  // A copy deleted in the File Explorer is written again (deleting is done in the app).
  fs.rmSync(path.join(docsRoot, "ana.p", "Poemas", "Nuevo.md"));
  await wait(4100);
  await pc.pcScan(ana);
  await pc.pcSettled();
  assert.ok(fs.existsSync(path.join(docsRoot, "ana.p", "Poemas", "Nuevo.md")));
});

test("changed in the folder and in the app at once: the folder's version stays as its own document", async () => {
  const { db } = await import("../../src/server/db");
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const ana = (await import("../../src/server/session")).plainUser(db().prepare("SELECT id, email, name, picture FROM users WHERE email = 'ana@example.com'").get() as never);
  const folder = await ws.createFolder(ana, "Notas");
  const doc = await ws.uploadDocument(ana, folder.id, "Lista.txt", Buffer.from("pan"));
  await pc.pcSettled();
  await wait(20);
  fs.writeFileSync(path.join(docsRoot, "ana.p", "Notas", "Lista.txt"), "pan y leche (desde el Bloc de notas)");
  await ws.saveContent(ana, doc.id, Buffer.from("pan y queso (desde la app)"), { baseVersion: doc.contentVersion });
  await pc.pcSettled();
  const files = ls("ana.p", "Notas");
  assert.equal(files.length, 2, files.join(", "));
  assert.equal(fs.readFileSync(path.join(docsRoot, "ana.p", "Notas", "Lista.txt"), "utf8"), "pan y queso (desde la app)");
  const kept = files.find((f) => f.startsWith("Lista (cambios en la PC"))!;
  assert.equal(fs.readFileSync(path.join(docsRoot, "ana.p", "Notas", kept), "utf8"), "pan y leche (desde el Bloc de notas)");
  assert.equal(ws.listDocuments(ana, folder.id, "name").length, 2, "and it is a document of the app too");
});
