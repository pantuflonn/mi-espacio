/**
 * Comments on documents in Favoritos: only on documents their owner put there, signed by the
 * account that writes them, deleted only by their author or the owner, never in the document.
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.OPEN_SIGNUP = "1";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

async function setup() {
  const { signInWithIdentity } = await import("../../src/server/session");
  const ws = await import("../../src/server/workspace");
  const people = await import("../../src/server/people");
  const ana = signInWithIdentity("google", { subject: "fc-ana", email: "fc-ana@example.com", emailVerified: true, name: "Ana", picture: null });
  const bruno = signInWithIdentity("google", { subject: "fc-bruno", email: "fc-bruno@example.com", emailVerified: true, name: "Bruno", picture: null });
  const folder = await ws.createFolder(ana, "Cuentos");
  const shown = await ws.createBlankDocument(ana, folder.id, "Cuento publicado");
  const hidden = await ws.createBlankDocument(ana, folder.id, "Borrador privado");
  await people.setShowcase(ana, [shown.id]);
  return { ana, bruno, shown, hidden, ws, people };
}

const anchor = { start: { story: "body", path: [0], off: 0 }, end: { story: "body", path: [0], off: 6 }, quote: "Érase " };

test("comments only on documents in Favoritos, signed by the account, with replies and fragments", async () => {
  const { ana, bruno, shown, hidden, ws } = await setup();
  const fc = await import("../../src/server/favorite-comments");
  const before = await ws.documentContent(ana, shown.id);

  // A private document can't be read or commented by anyone through Favoritos.
  assert.throws(() => fc.listFavoriteComments(bruno, ana.id, hidden.id), (e: { status?: number }) => e.status === 404);
  assert.throws(() => fc.addFavoriteComment(bruno, ana.id, hidden.id, { body: "hola" }), (e: { status?: number }) => e.status === 404);

  const c = fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "  Me encantó  ", anchor, author: "Alguien más" });
  assert.equal(c.body, "Me encantó");
  assert.equal(c.author.id, bruno.id, "the author is the signed-in account, whatever the page says");
  assert.deepEqual(c.anchor, { ...anchor, quote: "Érase" }, "the fragment is kept, its text tidied");
  const r = fc.addFavoriteComment(ana, ana.id, shown.id, { body: "¡Gracias!", parentId: c.id, anchor });
  assert.equal(r.parentId, c.id);
  assert.equal(r.anchor, null, "replies follow their thread's fragment");
  const rr = fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "De nada", parentId: r.id });
  assert.equal(rr.parentId, c.id, "answering a reply answers its thread");

  // A malformed fragment is dropped, the comment stays (about the whole document).
  const general = fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "General", anchor: { start: { story: "x" }, end: 3, quote: "" } });
  assert.equal(general.anchor, null);

  assert.throws(() => fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "   " }), (e: { status?: number }) => e.status === 400);
  assert.throws(() => fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "x".repeat(2001) }), (e: { status?: number }) => e.status === 400);

  const list = fc.listFavoriteComments(bruno, ana.id, shown.id).comments;
  assert.deepEqual(list.map((x) => x.body), ["Me encantó", "¡Gracias!", "De nada", "General"]);

  // The document itself never changes.
  const after = await ws.documentContent(ana, shown.id);
  assert.equal(after.doc.contentVersion, before.doc.contentVersion);
  assert.ok(after.bytes.equals(before.bytes));
});

test("deleting: the author or the owner; a thread goes with its replies; leaving Favoritos hides them", async () => {
  const { ana, bruno, shown, people } = await setup();
  const fc = await import("../../src/server/favorite-comments");
  const { signInWithIdentity } = await import("../../src/server/session");
  const carla = signInWithIdentity("google", { subject: "fc-carla", email: "fc-carla@example.com", emailVerified: true, name: "Carla", picture: null });

  const t = fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "Hilo de Bruno" });
  fc.addFavoriteComment(carla, ana.id, shown.id, { body: "Respuesta de Carla", parentId: t.id });
  const own = fc.addFavoriteComment(carla, ana.id, shown.id, { body: "Otro de Carla" });

  assert.throws(() => fc.deleteFavoriteComment(carla, t.id), (e: { status?: number }) => e.status === 403, "someone else's comment");
  fc.deleteFavoriteComment(carla, own.id);
  fc.deleteFavoriteComment(ana, t.id); // the owner moderates
  assert.deepEqual(fc.listFavoriteComments(bruno, ana.id, shown.id).comments.filter((x) => x.body.includes("Carla") || x.body.includes("Bruno")), []);
  assert.throws(() => fc.deleteFavoriteComment(bruno, t.id), (e: { status?: number }) => e.status === 404);

  const kept = fc.addFavoriteComment(bruno, ana.id, shown.id, { body: "Sigue acá" });
  await people.setShowcase(ana, []);
  assert.throws(() => fc.listFavoriteComments(bruno, ana.id, shown.id), (e: { status?: number }) => e.status === 404, "out of Favoritos: not readable");
  await people.setShowcase(ana, [shown.id]);
  assert.ok(fc.listFavoriteComments(bruno, ana.id, shown.id).comments.some((x) => x.id === kept.id), "back in Favoritos: its comments are back");
});
