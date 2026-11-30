/**
 * The library of someone who keeps their documents on their PC (online mode, «Esta PC»): a folder
 * of their computer read and written by the browser. Here the folder is in memory
 * (tests/memory-folder.ts); the store, the routes the service worker answers and the profile's
 * copies are the real ones.
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DeviceError, DeviceStore, diskName, newId } from "../../src/client/device/store";
import { handleLibraryRequest, isLibraryPath } from "../../src/client/device/routes";
import { Publisher } from "../../src/client/device/publisher";
import { MemFolder } from "../memory-folder";

function setup() {
  const root = new MemFolder();
  let t = 1_800_000_000_000;
  const clock = () => t;
  const store = new DeviceStore(root, clock);
  /** Time passes (the library looks at the disk again after a moment). */
  const later = (ms = 5000) => (t += ms);
  return { root, store, later };
}

const enc = (s: string) => new TextEncoder().encode(s);

async function rejectsWith(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (e: unknown) => e instanceof DeviceError && e.status === status && e.code === code);
}

test("folders and documents are ordinary folders and files on the disk", async () => {
  const { root, store } = setup();
  const f = await store.createFolder("Facultad");
  assert.match(f.id, /^[A-Za-z0-9_-]{8,40}$/, "ids the server accepts for the profile's copies");
  assert.deepEqual(root.names(), [".mi-espacio", "Facultad"]);
  const d = await store.createBlankDocument(f.id, "Resumen: tema 1");
  assert.equal(d.fileName, "Resumen: tema 1.docx");
  assert.equal(d.contentVersion, 1);
  assert.equal(d.editable, true);
  // «:» is not allowed in Windows names: the file gets a clean name, the title stays.
  assert.deepEqual(root.names("Facultad"), ["Resumen tema 1.docx"]);
  const { bytes, mime } = await store.readContent(d.id);
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), "PK", "a real .docx");
  assert.match(mime, /wordprocessingml/);
  const list = await store.listFolders(null);
  assert.equal(list.folders.length, 1);
  assert.equal(list.folders[0].documentCount, 1);
  assert.ok(JSON.parse(root.text(".mi-espacio/biblioteca.json")).docs[d.id], "the app's data lives in .mi-espacio");
});

test("two folders with the same name on disk get distinct sub-folders", async () => {
  const { root, store } = setup();
  await store.createFolder("Notas");
  await store.createFolder("notas");
  assert.deepEqual(root.names(), [".mi-espacio", "Notas", "notas (2)"]);
  assert.equal(diskName("con"), "_con");
  assert.equal(diskName("  a/b?.  "), "a b");
  assert.notEqual(newId(), newId());
});

test("saving needs the version that was opened; a newer one is never overwritten", async () => {
  const { root, store } = setup();
  const f = await store.createFolder("Trabajo");
  const d = await store.uploadDocument(f.id, "plan.txt", enc("uno"));
  const saved = await store.saveContent(d.id, enc("dos"), { baseVersion: 1, session: "sesion-aaaa" });
  assert.equal(saved.contentVersion, 2);
  assert.equal(root.text("Trabajo/plan.txt"), "dos");
  await rejectsWith(store.saveContent(d.id, enc("tres"), { baseVersion: 1 }), 409, "conflict");
  assert.equal(root.text("Trabajo/plan.txt"), "dos", "the newer content stays");

  // Changed outside the app (another program, or the person in the file explorer).
  root.writeOutside("Trabajo/plan.txt", "cambiado afuera");
  await assert.rejects(store.saveContent(d.id, enc("cuatro"), { baseVersion: 2 }), (e: unknown) => e instanceof DeviceError && e.code === "conflict" && e.extra.reason === "remote");
  assert.equal(root.text("Trabajo/plan.txt"), "cambiado afuera");
  const now = await store.getDocument(d.id);
  assert.equal(now.contentVersion, 3, "the outside change is a new version");
  const copy = await store.conflictCopy(d.id, enc("cuatro"));
  assert.match(copy.title, /^plan \(copia en conflicto /);
  assert.equal((await store.readContent(copy.id)).bytes.length, 6);
});

test("earlier versions are kept and can be restored", async () => {
  const { store, later } = setup();
  const f = await store.createFolder("Diario");
  const d = await store.uploadDocument(f.id, "hoy.md", enc("primera"));
  await store.saveContent(d.id, enc("segunda"), { baseVersion: 1, session: "sesion-uno" });
  await store.saveContent(d.id, enc("tercera"), { baseVersion: 2, session: "sesion-uno" });
  let revs = await store.listRevisions(d.id);
  assert.equal(revs.length, 1, "one per editing session (not every autosave)");
  later(11 * 60 * 1000);
  await store.saveContent(d.id, enc("cuarta"), { baseVersion: 3, session: "sesion-uno" });
  revs = await store.listRevisions(d.id);
  assert.equal(revs.length, 2, "and again after ten minutes");
  const oldest = revs[revs.length - 1];
  assert.equal(new TextDecoder().decode((await store.revisionContent(d.id, oldest.id)).bytes), "primera");
  const restored = await store.restoreRevision(d.id, oldest.id);
  assert.equal(new TextDecoder().decode((await store.readContent(d.id)).bytes), "primera");
  assert.equal(restored.contentVersion, 5);
  assert.equal((await store.listRevisions(d.id)).length, 3, "what was there before restoring is kept too");
  await rejectsWith(store.revisionContent(d.id, "../biblioteca.json"), 404, "not_found");
});

test("renaming and moving rename and move the files; deleting goes to the recycle bin", async () => {
  const { root, store } = setup();
  const a = await store.createFolder("A");
  const b = await store.createFolder("B");
  const d = await store.uploadDocument(a.id, "carta.txt", enc("hola"));
  await store.renameDocument(d.id, "Carta");
  assert.deepEqual(root.names("A"), ["Carta.txt"], "only the letter case changed (one file on Windows)");
  await store.renameDocument(d.id, "Carta final.txt");
  assert.deepEqual(root.names("A"), ["Carta final.txt"], "the extension typed with the name is not doubled");
  const moved = await store.moveDocument(d.id, b.id);
  assert.equal(moved.folderId, b.id);
  assert.deepEqual(root.names("A"), []);
  assert.equal(root.text("B/Carta final.txt"), "hola");
  const renamed = await store.renameFolder(b.id, "Bandeja");
  assert.equal(renamed.name, "Bandeja");
  assert.deepEqual(root.names(), [".mi-espacio", "A", "Bandeja"]);
  assert.equal(root.text("Bandeja/Carta final.txt"), "hola");
  // The file was copied: not a change made outside the app.
  await store.saveContent(d.id, enc("chau"), { baseVersion: moved.contentVersion });

  await store.deleteDocument(d.id);
  assert.deepEqual(root.names("Bandeja"), []);
  const bin = root.names(".mi-espacio/papelera");
  assert.equal(bin.length, 1);
  assert.match(bin[0], /Carta final\.txt$/);
  await store.uploadDocument(a.id, "otro.txt", enc("x"));
  const gone = await store.deleteFolder(a.id);
  assert.equal(gone.docIds.length, 1);
  assert.deepEqual(root.names(), [".mi-espacio", "Bandeja"]);
  assert.equal(root.names(".mi-espacio/papelera").length, 2);
  await rejectsWith(store.getFolder(a.id), 404, "not_found");
});

test("folders and files added or removed outside the app show up (or go) on their own", async () => {
  const { root, store, later } = setup();
  await store.listFolders(null);
  root.writeOutside("Recetas/Torta.docx", "PK fake");
  root.writeOutside("Recetas/~$Torta.docx", "lock file of Word");
  root.writeOutside("Recetas/foto.jpg", "not a document");
  root.writeOutside("Recetas/lista.md", "- harina");
  later();
  const { folders } = await store.listFolders(null);
  assert.deepEqual(folders.map((f) => f.name), ["Recetas"]);
  const { documents } = await store.listDocuments(folders[0].id, "name");
  assert.deepEqual(documents.map((d) => d.fileName), ["lista.md", "Torta.docx"], "documents only (not Word's lock files or photos)");
  root.deleteOutside("Recetas/lista.md");
  later();
  assert.equal((await store.listDocuments(folders[0].id, null)).documents.length, 1);
  const r = await store.rescan();
  assert.equal(r.removed, 0);
  root.deleteOutside("Recetas");
  later();
  assert.deepEqual((await store.listFolders(null)).folders, []);
});

test("order, sort preference, recents, search and covers", async () => {
  const { store, later } = setup();
  const x = await store.createFolder("Zeta");
  later();
  const y = await store.createFolder("Alfa");
  assert.deepEqual((await store.listFolders("name")).folders.map((f) => f.name), ["Alfa", "Zeta"]);
  assert.equal((await store.listFolders(null)).sort, "name", "the order chosen is remembered");
  await store.reorderFolders([y.id, x.id]);
  const manual = await store.listFolders(null);
  assert.equal(manual.sort, "manual");
  assert.deepEqual(manual.folders.map((f) => f.name), ["Alfa", "Zeta"]);

  const d1 = await store.uploadDocument(x.id, "informe anual.txt", enc("a"));
  later();
  const d2 = await store.uploadDocument(x.id, "presupuesto.txt", enc("b"));
  await store.markOpened(d1.id);
  assert.deepEqual((await store.recent(5)).documents.map((d) => d.id), [d1.id, d2.id]);
  const found = await store.search("INFORME", true);
  assert.deepEqual(found.documents.map((d) => d.id), [d1.id]);
  assert.equal(found.contentSearch, "unavailable");

  await rejectsWith(store.setCover("folder", x.id, enc("x"), "text/plain"), 400, "bad_request");
  await store.setCover("folder", x.id, enc("imagen"), "image/webp");
  const folder = await store.getFolder(x.id);
  assert.equal(folder.hasCover, true);
  const cover = await store.coverContent("folder", x.id);
  assert.equal(cover.mime, "image/webp");
  await store.removeCover("folder", x.id);
  assert.equal((await store.getFolder(x.id)).hasCover, false);
  await rejectsWith(store.coverContent("folder", x.id), 404, "not_found");
});

test("the service worker's routes answer like the server", async () => {
  const { store } = setup();
  const call = (path: string, init?: RequestInit) => {
    const url = new URL(path, "http://localhost");
    return handleLibraryRequest(store, new Request(url, init), url);
  };
  assert.ok(isLibraryPath("/api/folders/x/documents"));
  assert.ok(!isLibraryPath("/api/people"));
  assert.ok(!isLibraryPath("/api/profile/folders"));

  let res = await call("/api/folders", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Ideas" }) });
  assert.equal(res.status, 201);
  const folder = (await res.json()) as { id: string };
  res = await call(`/api/folders/${folder.id}/upload`, { method: "POST", headers: { "X-File-Name": encodeURIComponent("Ñandú.txt") }, body: "texto" });
  assert.equal(res.status, 201);
  const doc = (await res.json()) as { id: string; fileName: string; contentVersion: number };
  assert.equal(doc.fileName, "Ñandú.txt");

  res = await call(`/api/documents/${doc.id}/content?download=1`);
  assert.equal(res.headers.get("X-Content-Version"), "1");
  assert.match(res.headers.get("Content-Disposition") ?? "", /^attachment; .*filename\*=UTF-8''%C3%91and%C3%BA\.txt/);
  assert.equal(await res.text(), "texto");

  res = await call(`/api/documents/${doc.id}/content?baseVersion=1&session=abcdefgh`, { method: "PUT", body: "nuevo" });
  assert.equal(res.status, 200);
  res = await call(`/api/documents/${doc.id}/content?baseVersion=1`, { method: "PUT", body: "viejo" });
  assert.equal(res.status, 409);
  const conflict = (await res.json()) as { error: string; currentVersion: number; reason: string };
  assert.deepEqual([conflict.error, conflict.currentVersion, conflict.reason], ["conflict", 2, "version"]);

  res = await call(`/api/documents/${doc.id}/editing`, { method: "POST", body: JSON.stringify({ session: "abcdefgh", label: "esta pestaña" }) });
  assert.equal(((await res.json()) as { otherEditor: unknown }).otherEditor, null);
  res = await call(`/api/documents/${doc.id}/revisions`);
  assert.equal(((await res.json()) as { revisions: unknown[] }).revisions.length, 1);
  res = await call(`/api/documents/${doc.id}`, { method: "PATCH", body: JSON.stringify({ title: "Ñandú grande" }) });
  assert.equal(((await res.json()) as { fileName: string }).fileName, "Ñandú grande.txt");
  res = await call(`/api/documents/${doc.id}/email`, { method: "POST", body: "{}" });
  assert.equal(res.status, 409);
  assert.equal(((await res.json()) as { error: string }).error, "device_storage");
  res = await call(`/api/documents/nope`);
  assert.equal(res.status, 404);
  res = await call("/api/search?q=%C3%B1and%C3%BA");
  assert.equal(((await res.json()) as { documents: unknown[] }).documents.length, 1);
  res = await call(`/api/folders/${folder.id}`, { method: "DELETE" });
  assert.deepEqual(await res.json(), { ok: true });
});

/** A server that keeps the profile's copies like src/server/published.ts. */
function fakeServer() {
  const folders = new Map<string, { name: string; onProfile: boolean }>();
  const documents = new Map<string, { folderId: string; title: string; ext: string; version: number; body: string; cover: string | null }>();
  const folderCovers = new Map<string, string>();
  let showcase: string[] = [];
  const log: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    log.push(`${method} ${url.pathname}`);
    const ok = (body: unknown = { ok: true }, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status });
    const m = url.pathname.match(/^\/api\/publish(?:\/(folders|documents)\/([^/]+)(\/cover)?)?$/);
    if (!m) return ok({ error: "not_found", message: "?" }, 404);
    const [, kind, id, cover] = m;
    if (!kind) {
      return ok({
        folders: [...folders].map(([fid, f]) => ({ id: fid, ...f })),
        documents: [...documents].map(([did, d]) => ({ id: did, folderId: d.folderId, title: d.title, ext: d.ext, version: d.version })),
        showcase,
      });
    }
    const body = typeof init?.body === "string" ? init.body : init?.body ? new TextDecoder().decode(init.body as Uint8Array) : "";
    if (cover) {
      if (kind === "folders") method === "PUT" ? folderCovers.set(id, body) : folderCovers.delete(id);
      else documents.get(id)!.cover = method === "PUT" ? body : null;
      return ok();
    }
    if (kind === "folders") {
      if (method === "PUT") {
        const { name } = JSON.parse(body) as { name: string };
        folders.set(id, { name, onProfile: folders.get(id)?.onProfile ?? false });
        return ok({ id, name });
      }
      folders.delete(id);
      for (const [did, d] of documents) if (d.folderId === id) documents.delete(did);
      return ok(null, 204);
    }
    if (method === "PUT") {
      const folderId = url.searchParams.get("folderId")!;
      if (!folders.has(folderId)) return ok({ error: "not_found", message: "Primero hay que mostrar su carpeta" }, 404);
      const [, title, ext] = url.searchParams.get("fileName")!.match(/^(.*)\.([^.]+)$/)!;
      const prev = documents.get(id);
      documents.set(id, { folderId, title, ext, version: (prev?.version ?? 0) + 1, body, cover: prev?.cover ?? null });
      return ok({ id });
    }
    documents.delete(id);
    return ok(null, 204);
  }) as typeof fetch;
  return {
    fetcher,
    folders,
    documents,
    folderCovers,
    log,
    setShowcase: (ids: string[]) => (showcase = ids),
    setOnProfile: (ids: string[]) => {
      for (const [fid, f] of folders) f.onProfile = ids.includes(fid);
    },
  };
}

test("the profile gets copies of what is shown, new ones when they change, and nothing else", async () => {
  const { store } = setup();
  const server = fakeServer();
  const publisher = new Publisher(store, "http://localhost", server.fetcher);
  const shown = await store.createFolder("Cuentos");
  const hidden = await store.createFolder("Privado");
  const story = await store.uploadDocument(shown.id, "El faro.txt", enc("Había una vez"));
  await store.uploadDocument(shown.id, "portada.png", enc("png"));
  const diary = await store.uploadDocument(hidden.id, "diario.txt", enc("secreto"));
  const fav = await store.uploadDocument(hidden.id, "poema.md", enc("verso"));

  // Nothing shown yet: nothing leaves the computer.
  await publisher.sync();
  assert.equal(server.documents.size, 0);
  assert.equal(server.folders.size, 0);

  // «Cuentos» on the profile and the poem in Favoritos (before the server is told).
  await publisher.sync({ folders: [shown.id], withdraw: false });
  server.setOnProfile([shown.id]);
  await publisher.sync({ showcase: [fav.id], withdraw: false });
  server.setShowcase([fav.id]);
  assert.deepEqual([...server.documents.keys()].sort(), [story.id, fav.id].sort(), "the story and the poem; not the diary, not the picture");
  assert.ok(server.folders.has(hidden.id), "the poem's folder holds its copy");
  assert.equal(server.folders.get(hidden.id)!.onProfile, false, "but it isn't shown on the profile");
  assert.ok(!server.documents.has(diary.id));

  // Up to date: nothing is sent again.
  server.log.length = 0;
  await publisher.sync();
  assert.deepEqual(server.log, ["GET /api/publish"]);

  // A save sends a new copy; a cover goes with it.
  await store.saveContent(story.id, enc("Había una vez un faro"), { baseVersion: 1 });
  await store.setCover("document", story.id, enc("img"), "image/png");
  await store.setCover("folder", shown.id, enc("tapa"), "image/jpeg");
  await publisher.sync();
  assert.equal(server.documents.get(story.id)!.body, "Había una vez un faro");
  assert.equal(server.documents.get(story.id)!.cover, "img");
  assert.equal(server.folderCovers.get(shown.id), "tapa");

  // Renamed and moved: the copy follows.
  await store.renameDocument(story.id, "El faro (final)");
  await publisher.sync();
  assert.equal(server.documents.get(story.id)!.title, "El faro (final)");

  // The poem leaves Favoritos: its copy and its folder are withdrawn.
  server.setShowcase([]);
  await publisher.sync();
  assert.ok(!server.documents.has(fav.id));
  assert.ok(!server.folders.has(hidden.id));
  assert.ok(server.documents.has(story.id));

  // Deleted on the PC: withdrawn from the profile too.
  await store.deleteDocument(story.id);
  await publisher.sync();
  assert.equal(server.documents.size, 0);
  assert.ok(server.folders.has(shown.id), "the folder is still shown (empty)");
});

test("an error from the server reaches the person when they ask to show something", async () => {
  const { store } = setup();
  const f = await store.createFolder("Grande");
  await store.uploadDocument(f.id, "libro.txt", enc("..."));
  const publisher = new Publisher(store, "http://localhost", (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/api/publish") return new Response(JSON.stringify({ folders: [], documents: [], showcase: [] }));
    if (url.pathname.startsWith("/api/publish/documents/") && init?.method === "PUT") {
      return new Response(JSON.stringify({ error: "quota", message: "Lo que mostrás en tu perfil supera los 200 MB permitidos" }), { status: 413 });
    }
    return new Response(JSON.stringify({ ok: true }));
  }) as typeof fetch);
  await assert.rejects(publisher.sync({ folders: [f.id], withdraw: false }), (e: unknown) => e instanceof Error && /200 MB/.test(e.message));
});
