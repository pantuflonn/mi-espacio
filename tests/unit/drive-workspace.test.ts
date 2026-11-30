/**
 * The workspace over the Drive client, against the fake Drive API: the requests the app makes are
 * real Drive v3 requests (multipart uploads, queries, appProperties, revisions).
 */
import "./setup";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createFakeGoogle } from "../fake-google/drive-server";

const fake = createFakeGoogle("tok");
let base = "";

before(async () => {
  await new Promise<void>((r) => fake.server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  process.env.GOOGLE_API_BASE = base;
  process.env.GOOGLE_OAUTH_TOKEN_URL = `${base}/token`;
});
after(() => fake.server.close());

async function setupUser() {
  const s = await import("../../src/server/session");
  const o = await import("../../src/server/google/oauth");
  const user = s.upsertUser("drive@example.com", "Drive", null);
  o.storeGrant(user.id, "drive", { access_token: "tok", refresh_token: "r", expires_in: 3600, scope: "https://www.googleapis.com/auth/drive.file", token_type: "Bearer" }, "drive@example.com");
  return user;
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("the workspace lives in one app folder in Drive, with covers apart", async () => {
  const user = await setupUser();
  const w = await import("../../src/server/workspace");
  const folder = await w.createFolder(user, "Juegos");
  const doc = await w.createBlankDocument(user, folder.id, "Reseña");
  await w.setCover(user, "folder", folder.id, PNG, "image/png");
  await w.setCover(user, "document", doc.id, PNG, "image/png");
  const all = [...fake.files.values()];
  const root = all.find((f) => f.appProperties.wsRole === "root")!;
  assert.equal(root.name, "Mi Espacio de Trabajo");
  const covers = all.find((f) => f.appProperties.wsRole === "covers")!;
  assert.deepEqual(covers.parents, [root.id]);
  const driveFolder = all.find((f) => f.appProperties.wsId === folder.id)!;
  assert.deepEqual(driveFolder.parents, [root.id]);
  assert.equal(driveFolder.name, "Juegos");
  const driveDoc = all.find((f) => f.appProperties.wsId === doc.id)!;
  assert.equal(driveDoc.name, "Reseña.docx");
  assert.equal(driveDoc.mimeType, "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "stored as DOCX, not converted");
  assert.deepEqual(driveDoc.parents, [driveFolder.id]);
  await new Promise((r) => setTimeout(r, 50));
  const coverFiles = all.filter((f) => f.appProperties.wsRole === "cover");
  assert.equal(coverFiles.length, 2);
  assert.ok(coverFiles.every((c) => c.parents[0] === covers.id));
  assert.equal(driveDoc.appProperties.wsCover, coverFiles.find((c) => c.appProperties.wsTarget === `document:${doc.id}`)!.id);
});

test("a lost database is rebuilt from Drive: folders, documents, order and covers", async () => {
  const user = await setupUser();
  const w = await import("../../src/server/workspace");
  const { db } = await import("../../src/server/db");
  const second = await w.createFolder(user, "Facultad");
  await w.uploadDocument(user, second.id, "apunte.txt", Buffer.from("hola"));
  const before = w.listFolders(user, "manual").map((f) => [f.id, f.name, f.documentCount, f.hasCover]);
  db().exec("DELETE FROM documents; DELETE FROM folders; DELETE FROM workspaces;");
  assert.equal(w.listFolders(user, "manual").length, 0);
  await w.ensureWorkspace(user);
  const rebuilt = w.listFolders(user, "manual").map((f) => [f.id, f.name, f.documentCount, f.hasCover]);
  assert.deepEqual(rebuilt, before, "same ids, names, counts and covers");
  assert.equal([...fake.files.values()].filter((f) => f.appProperties.wsRole === "root").length, 1, "no second root folder was created");
});

test("changes made directly in Drive are noticed: rename, trash, edited content", async () => {
  const user = await setupUser();
  const w = await import("../../src/server/workspace");
  const folder = await w.createFolder(user, "Sincronizar");
  const a = await w.createBlankDocument(user, folder.id, "Uno");
  const b = await w.createBlankDocument(user, folder.id, "Dos");
  const fa = [...fake.files.values()].find((f) => f.appProperties.wsId === a.id)!;
  const fb = [...fake.files.values()].find((f) => f.appProperties.wsId === b.id)!;
  // Saving over a file someone changed in Drive is refused (no silent overwrite).
  fa.revisions.push({ ...fa.revisions[0], id: "changed-in-drive", bytes: Buffer.from("x") });
  await assert.rejects(w.saveContent(user, a.id, Buffer.from("PK mine"), { baseVersion: 1 }), (e: any) => e.status === 409 && e.extra.reason === "remote");
  fa.name = "Uno renombrado.docx";
  fb.trashed = true;
  const r = await w.reconcile(user);
  assert.ok(r.renamed >= 1 && r.removed >= 1 && r.changed >= 1);
  assert.equal(w.getDocument(user, a.id).title, "Uno renombrado");
  assert.throws(() => w.getDocument(user, b.id));
  // After syncing, the new version is the base and saving works again.
  const v = w.getDocument(user, a.id).contentVersion;
  const saved = await w.saveContent(user, a.id, Buffer.from("PK mine"), { baseVersion: v });
  assert.equal(saved.contentVersion, v + 1);
});

test("Drive outages are retried; rejected tokens are renewed; a revoked grant asks to reconnect", async () => {
  const user = await setupUser();
  const w = await import("../../src/server/workspace");
  await fetch(`${base}/__fail?n=2`);
  const f = await w.createFolder(user, "Reintentos");
  assert.equal(f.name, "Reintentos", "two 503s in a row were retried");
  const { db } = await import("../../src/server/db");
  const { encryptSecret } = await import("../../src/server/crypto");
  db().prepare("UPDATE google_grants SET access_token_enc = ?").run(encryptSecret("stale"));
  const g = await w.createFolder(user, "Con token renovado");
  assert.equal(g.name, "Con token renovado", "a 401 renews the access token and retries");
  db().prepare("UPDATE google_grants SET access_token_enc = ?, refresh_token_enc = ?").run(encryptSecret("stale"), encryptSecret("revoked-refresh"));
  await assert.rejects(w.createFolder(user, "x"), (e: any) => e.status === 401 && e.code === "google_reauth");
});

test("large files go through a resumable upload", async () => {
  const user = await setupUser();
  const w = await import("../../src/server/workspace");
  const f = await w.createFolder(user, "Grandes");
  const big = Buffer.alloc(6 * 1024 * 1024, 7);
  big.write("%PDF-1.7", 0);
  const doc = await w.uploadDocument(user, f.id, "grande.pdf", big);
  assert.equal(doc.size, big.length);
  const { bytes } = await w.documentContent(user, doc.id);
  assert.ok(bytes.equals(big));
});
