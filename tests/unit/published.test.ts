/**
 * Online (STORAGE_MODE=online): each person chooses where their documents live. For someone who
 * keeps them on their PC the server has no library, only the copies of what they show on their
 * profile; others read and comment those copies as usual.
 */
process.env.STORAGE_MODE = "online";
process.env.OPEN_SIGNUP = "1";
process.env.PUBLISHED_QUOTA_MB = "1";
delete process.env.ALLOWED_EMAILS;
import "./setup";
import { dataDir } from "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";

const status = (n: number, code?: string) => (e: { status?: number; code?: string }) => e.status === n && (!code || e.code === code);

async function mods() {
  return {
    session: await import("../../src/server/session"),
    http: await import("../../src/server/http"),
    choice: await import("../../src/server/storage-choice"),
    pub: await import("../../src/server/published"),
    people: await import("../../src/server/people"),
    fc: await import("../../src/server/favorite-comments"),
  };
}

function sign(m: Awaited<ReturnType<typeof mods>>, who: string) {
  return m.session.signInWithIdentity("google", { subject: `sub-${who}`, email: `${who}@example.com`, emailVerified: true, name: who, picture: null });
}

function requestAs(m: Awaited<ReturnType<typeof mods>>, userId: string) {
  const { token } = m.session.createSession(userId, "test");
  return new NextRequest("http://localhost:3000/api/folders", { headers: { cookie: `${m.session.SESSION_COOKIE}=${token}` } });
}

test("each account chooses once; the server's library answers only accounts that keep it there", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const bruno = sign(m, "bruno");
  assert.equal(m.choice.storageWhere(ana.id), null);
  assert.throws(() => m.http.workspaceUser(requestAs(m, ana.id)), status(409, "storage_unset"));
  m.choice.writeStorageWhere(ana.id, "device");
  m.choice.writeStorageWhere(bruno.id, "drive");
  assert.equal(m.choice.keepsOnDevice(ana.id), true);
  assert.equal(m.choice.keepsOnDevice(bruno.id), false);
  assert.throws(() => m.http.workspaceUser(requestAs(m, ana.id)), status(409, "device_storage"), "ana's documents are on her PC, not here");
  assert.equal(m.http.workspaceUser(requestAs(m, bruno.id)).id, bruno.id);
  assert.throws(() => m.pub.publishedState(bruno), status(409, "not_device"));
});

test("copies of what is shown: readable and commentable by others, withdrawn and shown again with their comments", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const carla = sign(m, "carla");
  m.choice.writeStorageWhere(ana.id, "device");
  m.choice.writeStorageWhere(carla.id, "device");

  const folderId = "carpetaCuentos1";
  const docId = "documentoFaro01";
  await m.pub.publishFolder(ana, folderId, { name: "Cuentos", sort: 0 });
  await assert.rejects(m.pub.publishDocument(ana, docId, "noexiste1234", "El faro.txt", Buffer.from("x")), status(404));
  await assert.rejects(m.pub.publishDocument(ana, docId, folderId, "foto.pdf", Buffer.from("x")), status(400), "only text documents are shown");
  await m.pub.publishDocument(ana, docId, folderId, "El faro.txt", Buffer.from("Había una vez"));
  let state = m.pub.publishedState(ana);
  assert.deepEqual(state.folders, [{ id: folderId, name: "Cuentos", onProfile: false }]);
  assert.deepEqual(state.documents.map((d) => [d.id, d.title, d.ext]), [[docId, "El faro", "txt"]]);
  assert.ok(fs.existsSync(path.join(dataDir, "publicados", ana.id)), "the copies live apart, per account");

  // Another account can't take those ids.
  await assert.rejects(m.pub.publishFolder(carla, folderId, { name: "Mía" }), status(409, "id_taken"));
  await assert.rejects(m.pub.publishDocument(carla, docId, folderId, "x.txt", Buffer.from("x")), status(409, "id_taken"));

  // Shown on the profile: Carla reads and comments it.
  await m.people.setShelfFolders(ana, [folderId]);
  state = m.pub.publishedState(ana);
  assert.equal(state.folders[0].onProfile, true);
  const read = await m.people.showcaseContent(carla, ana.id, docId);
  assert.equal(read.bytes.toString(), "Había una vez");
  const comment = m.fc.addFavoriteComment(carla, ana.id, docId, { body: "¡Lindo!" });

  // A new version of the copy.
  await m.pub.publishDocument(ana, docId, folderId, "El faro.txt", Buffer.from("Había una vez un faro"));
  assert.equal((await m.people.showcaseContent(carla, ana.id, docId)).bytes.toString(), "Había una vez un faro");

  // Withdrawn: gone for others. Shown again: the comments come back.
  await m.pub.unpublishDocument(ana, docId);
  await assert.rejects(m.people.showcaseContent(carla, ana.id, docId), status(404));
  await m.pub.publishDocument(ana, docId, folderId, "El faro.txt", Buffer.from("Otra vez"));
  assert.ok(m.fc.listFavoriteComments(carla, ana.id, docId).comments.some((c) => c.id === comment.id));

  // Favoritos needs the copy first (the browser sends it before telling the server).
  await assert.rejects(m.people.setShowcase(ana, ["noPublicado01"]), status(404));
  await m.people.setShowcase(ana, [docId]);
  assert.deepEqual(m.pub.publishedState(ana).showcase, [docId]);

  // The whole folder withdrawn.
  await m.pub.unpublishFolder(ana, folderId);
  state = m.pub.publishedState(ana);
  assert.deepEqual([state.folders.length, state.documents.length], [0, 0]);
});

test("what someone shows has a size limit", async () => {
  const m = await mods();
  const dario = sign(m, "dario");
  m.choice.writeStorageWhere(dario.id, "device");
  await m.pub.publishFolder(dario, "carpetaGrande1", { name: "Libros" });
  await m.pub.publishDocument(dario, "libroUno000001", "carpetaGrande1", "uno.txt", Buffer.alloc(700 * 1024, 97));
  await assert.rejects(m.pub.publishDocument(dario, "libroDos000001", "carpetaGrande1", "dos.txt", Buffer.alloc(500 * 1024, 98)), status(413, "quota"));
  // Replacing a copy counts its new size, not both.
  await m.pub.publishDocument(dario, "libroUno000001", "carpetaGrande1", "uno.txt", Buffer.alloc(900 * 1024, 99));
});
