/**
 * 0.3.7 · Folders inside folders (only the first level is on Inicio) and the app's own Papelera:
 * deleting sends there, Restaurar puts it back where it was (also in Documentos › Miiseik documentos),
 * Eliminar para siempre / Vaciar erase, and «Vaciar sola» (off until turned on) erases after 7 days.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const docsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "miiseik-papelera-"));
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.LOGIN = "off";
process.env.MIISEIK_DOCUMENTOS = docsRoot;
delete process.env.MI_ESPACIO_ESCRITORIO;
delete process.env.SUPABASE_URL;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

const DAY = 24 * 60 * 60 * 1000;
const ls = (...p: string[]) => fs.readdirSync(path.join(docsRoot, ...p)).sort();
const has = (...p: string[]) => fs.existsSync(path.join(docsRoot, ...p));

async function setup(email = "ana@example.com", username = "ana.p") {
  const { upsertUser } = await import("../../src/server/session");
  const { markProfileSetup } = await import("../../src/server/profile");
  const { setUsername } = await import("../../src/server/social");
  const u = upsertUser(email, "Ana", null);
  setUsername(u, username);
  markProfileSetup(u);
  return u;
}

test("folders inside folders: only the first level is on Inicio; paths everywhere; the same in the PC", async () => {
  const ana = await setup();
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const facultad = await ws.createFolder(ana, "Facultad");
  const calculos = await ws.createFolder(ana, "Cálculos matemáticos", facultad.id);
  const tema = await ws.createFolder(ana, "Tema 1", calculos.id);
  await ws.uploadDocument(ana, calculos.id, "Derivadas.txt", Buffer.from("d/dx"));
  assert.deepEqual(
    ws.listFolders(ana, "manual").map((f) => f.name),
    ["Facultad"],
    "Inicio: only the first level",
  );
  assert.equal(ws.listFolders(ana, "manual")[0].folderCount, 1);
  assert.deepEqual(
    ws.listSubfolders(ana, facultad.id, "manual").map((f) => [f.name, f.folderCount, f.documentCount]),
    [["Cálculos matemáticos", 1, 1]],
  );
  const got = ws.getFolder(ana, tema.id);
  assert.deepEqual(
    got.path?.map((p) => p.name),
    ["Facultad", "Cálculos matemáticos", "Tema 1"],
  );
  assert.equal(got.parentId, calculos.id);
  assert.deepEqual(
    ws.allFolders(ana).map((f) => f.pathName),
    ["Facultad", "Facultad › Cálculos matemáticos", "Facultad › Cálculos matemáticos › Tema 1"],
  );
  // How deep: 8 levels.
  let deep = tema.id;
  for (let i = 4; i <= 8; i++) deep = (await ws.createFolder(ana, `Nivel ${i}`, deep)).id;
  await assert.rejects(ws.createFolder(ana, "Nivel 9", deep), /8 niveles/);

  await pc.pcSettled();
  assert.deepEqual(ls("ana.p"), ["Facultad"]);
  assert.deepEqual(ls("ana.p", "Facultad", "Cálculos matemáticos"), ["Derivadas.txt", "Tema 1"]);
  // Renaming the folder above moves everything inside it.
  await ws.renameFolder(ana, facultad.id, "Universidad");
  await pc.pcSettled();
  assert.deepEqual(ls("ana.p"), ["Universidad"]);
  assert.ok(has("ana.p", "Universidad", "Cálculos matemáticos", "Derivadas.txt"));
  // A document saved again is written in the renamed place, not in a new «Facultad».
  const doc = ws.listDocuments(ana, calculos.id, "manual")[0];
  await ws.saveContent(ana, doc.id, Buffer.from("d/dx, v2"), { baseVersion: doc.contentVersion });
  await pc.pcSettled();
  assert.deepEqual(ls("ana.p"), ["Universidad"]);
  assert.equal(fs.readFileSync(path.join(docsRoot, "ana.p", "Universidad", "Cálculos matemáticos", "Derivadas.txt"), "utf8"), "d/dx, v2");

  // A folder made in the PC inside another one is a folder inside that one in the app.
  fs.mkdirSync(path.join(docsRoot, "ana.p", "Universidad", "Álgebra"));
  fs.writeFileSync(path.join(docsRoot, "ana.p", "Universidad", "Álgebra", "Matrices.txt"), "[1 0; 0 1]");
  await pc.pcScan(ana);
  const subs = ws.listSubfolders(ana, facultad.id, "manual");
  assert.deepEqual(
    subs.map((f) => f.name),
    ["Cálculos matemáticos", "Álgebra"],
  );
  const algebra = subs[1];
  assert.deepEqual(
    ws.listDocuments(ana, algebra.id, "manual").map((d) => d.fileName),
    ["Matrices.txt"],
  );
  assert.deepEqual(
    ws.listFolders(ana, "manual").map((f) => f.name),
    ["Universidad"],
    "it isn't on Inicio",
  );
});

test("Papelera: a document goes there and comes back to its place (also its file in the PC)", async () => {
  const ana = await setup("bea@example.com", "bea");
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const trash = await import("../../src/server/papelera");
  assert.equal(trash.autoEmptyOn(ana), false, "«Vaciar sola» is off until turned on");
  const f = await ws.createFolder(ana, "Apuntes");
  const sub = await ws.createFolder(ana, "Física", f.id);
  const doc = await ws.uploadDocument(ana, sub.id, "Clase.txt", Buffer.from("F = m·a"));
  await pc.pcSettled();
  await ws.deleteDocument(ana, doc.id);
  await pc.pcSettled();
  assert.equal(ws.listDocuments(ana, sub.id, "manual").length, 0);
  assert.ok(!has("bea", "Apuntes", "Física", "Clase.txt"));
  assert.deepEqual(ls("bea", ".papelera"), ["Clase.txt"], "the app's own .papelera, not Windows'");
  const list = await trash.listTrash(ana);
  assert.deepEqual(
    list.items.map((i) => [i.kind, i.name, i.place, i.expiresAt]),
    [["document", "Clase", "Apuntes › Física", null]],
  );
  const r = await trash.restoreTrash(ana, "document", doc.id);
  assert.equal(r.folderId, sub.id);
  assert.deepEqual(r.alsoRestored, []);
  await pc.pcSettled();
  assert.equal(ws.getDocument(ana, doc.id).folderId, sub.id);
  assert.equal(fs.readFileSync(path.join(docsRoot, "bea", "Apuntes", "Física", "Clase.txt"), "utf8"), "F = m·a");
  assert.deepEqual(ls("bea", ".papelera"), [], "it left .papelera");
  assert.equal((await ws.documentContent(ana, doc.id)).bytes.toString(), "F = m·a");
  assert.equal((await trash.listTrash(ana)).items.length, 0);
});

test("Papelera: a folder goes with everything inside it, as one entry, and comes back whole", async () => {
  const ana = await setup("caro@example.com", "caro");
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const trash = await import("../../src/server/papelera");
  const f = await ws.createFolder(ana, "Facultad");
  const sub = await ws.createFolder(ana, "Cálculos", f.id);
  await ws.uploadDocument(ana, f.id, "Horarios.txt", Buffer.from("lunes"));
  const d2 = await ws.uploadDocument(ana, sub.id, "Límites.txt", Buffer.from("lim"));
  await pc.pcSettled();
  fs.writeFileSync(path.join(docsRoot, "caro", "Facultad", "Cálculos", "foto.jpg"), "una foto que puso la persona");
  const went = await ws.deleteFolder(ana, f.id);
  assert.deepEqual(went.sort(), [f.id, sub.id].sort(), "the folders that went (the editor lets go of them)");
  await pc.pcSettled();
  assert.deepEqual(ws.listFolders(ana, "manual"), []);
  assert.deepEqual(ls("caro", ".papelera"), ["Facultad"]);
  const items = (await trash.listTrash(ana)).items;
  assert.deepEqual(
    items.map((i) => [i.kind, i.name, i.folders, i.documents, i.place]),
    [["folder", "Facultad", 1, 2, null]],
    "one entry for the folder; what went with it isn't listed apart",
  );
  await trash.restoreTrash(ana, "folder", f.id);
  await pc.pcSettled();
  assert.deepEqual(
    ws.listFolders(ana, "manual").map((x) => x.name),
    ["Facultad"],
  );
  assert.deepEqual(
    ws.listSubfolders(ana, f.id, "manual").map((x) => x.name),
    ["Cálculos"],
  );
  assert.equal(ws.getDocument(ana, d2.id).folderId, sub.id);
  assert.deepEqual(ls("caro", "Facultad", "Cálculos"), ["Límites.txt", "foto.jpg"], "back in its place, with what the person had put there");
  assert.deepEqual(ls("caro", ".papelera"), []);
  await pc.pcScan(ana);
  assert.equal(ws.listDocuments(ana, sub.id, "manual").length, 1, "no copies taken as new documents");
});

test("Papelera: restoring something whose folder is in the Papelera brings the folder back too", async () => {
  const ana = await setup("dani@example.com", "dani");
  const ws = await import("../../src/server/workspace");
  const trash = await import("../../src/server/papelera");
  const f = await ws.createFolder(ana, "Viejos");
  const a = await ws.uploadDocument(ana, f.id, "A.txt", Buffer.from("a"));
  const b = await ws.uploadDocument(ana, f.id, "B.txt", Buffer.from("b"));
  await ws.deleteDocument(ana, a.id);
  await ws.deleteFolder(ana, f.id);
  assert.deepEqual(
    (await trash.listTrash(ana)).items.map((i) => i.name).sort(),
    ["A", "Viejos"],
    "A was deleted on its own before: its own entry",
  );
  const r = await trash.restoreTrash(ana, "document", a.id);
  assert.deepEqual(r.alsoRestored, ["Viejos"]);
  assert.deepEqual(
    ws.listDocuments(ana, f.id, "name").map((d) => d.title),
    ["A", "B"],
  );
  void b;
  await assert.rejects(trash.restoreTrash(ana, "document", a.id), /ya no está en la papelera/);
});

test("Papelera: Eliminar para siempre and Vaciar erase it (content and history); «Vaciar sola» after 7 days", async () => {
  const ana = await setup("eli@example.com", "eli");
  const ws = await import("../../src/server/workspace");
  const pc = await import("../../src/server/pc-folder");
  const trash = await import("../../src/server/papelera");
  const { localStoreDir } = await import("../../src/server/storage");
  const store = localStoreDir(ana.id);
  const f = await ws.createFolder(ana, "Borrador");
  const sub = await ws.createFolder(ana, "Dentro", f.id);
  const doc = await ws.uploadDocument(ana, sub.id, "Nota.txt", Buffer.from("x"));
  const remote = (await import("../../src/server/db")).db().prepare("SELECT remote_id FROM documents WHERE id = ?").get(doc.id) as { remote_id: string };
  await pc.pcSettled();
  await ws.deleteFolder(ana, f.id);
  await pc.pcSettled();
  assert.ok(fs.existsSync(path.join(store, `${remote.remote_id}.bin`)), "in the Papelera, still kept");
  await trash.purgeTrash(ana, "folder", f.id);
  await pc.pcSettled();
  assert.ok(!fs.existsSync(path.join(store, `${remote.remote_id}.bin`)), "erased");
  assert.ok(!fs.existsSync(path.join(store, `${remote.remote_id}.revs`)), "with its history");
  assert.deepEqual(ls("eli", ".papelera"), [], "and its copy in .papelera");
  assert.equal((await trash.listTrash(ana)).items.length, 0);
  assert.throws(() => ws.getFolder(ana, sub.id), /no existe/);

  // Vaciar papelera.
  const g = await ws.createFolder(ana, "Otra");
  const d1 = await ws.uploadDocument(ana, g.id, "1.txt", Buffer.from("1"));
  const d2 = await ws.uploadDocument(ana, g.id, "2.txt", Buffer.from("2"));
  await ws.deleteDocument(ana, d1.id);
  await ws.deleteDocument(ana, d2.id);
  assert.equal(await trash.emptyTrash(ana), 2);
  assert.equal((await trash.listTrash(ana)).items.length, 0);

  // «Vaciar sola»: off, nothing goes; on, what has more than 7 days goes.
  const d3 = await ws.uploadDocument(ana, g.id, "3.txt", Buffer.from("3"));
  const d4 = await ws.uploadDocument(ana, g.id, "4.txt", Buffer.from("4"));
  await ws.deleteDocument(ana, d3.id);
  const later = Date.now() + 8 * DAY;
  assert.equal(await trash.purgeExpired(ana, { force: true, clock: later }), 0, "off: it stays");
  trash.setAutoEmpty(ana, true);
  const listed = await trash.listTrash(ana);
  assert.ok(listed.items[0].expiresAt! > Date.now() + 6 * DAY && listed.items[0].expiresAt! <= Date.now() + 7 * DAY + 1000, "says when it goes");
  await ws.deleteDocument(ana, d4.id);
  // d4 was deleted «today»: 8 days after d3 only d3 is older than 7 days… both are, from `later`;
  // so check with a clock 3 days ahead: nothing goes yet.
  assert.equal(await trash.purgeExpired(ana, { force: true, clock: Date.now() + 3 * DAY }), 0);
  assert.equal(await trash.purgeExpired(ana, { force: true, clock: later }), 2);
  assert.equal((await trash.listTrash(ana)).items.length, 0);
});
