/**
 * People here: the administrator, sign-up, unique usernames, public and private profiles with
 * follow requests, the folders shown on a profile, blocks, reports and suspended accounts.
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
delete process.env.OPEN_SIGNUP;
delete process.env.ALLOWED_EMAILS;
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NextRequest } from "next/server";

const status = (n: number) => (e: { status?: number }) => e.status === n;

async function mods() {
  return {
    session: await import("../../src/server/session"),
    social: await import("../../src/server/social"),
    people: await import("../../src/server/people"),
    ws: await import("../../src/server/workspace"),
    fc: await import("../../src/server/favorite-comments"),
    mod: await import("../../src/server/moderation"),
    setup: await import("../../src/server/setup"),
  };
}

function sign(m: Awaited<ReturnType<typeof mods>>, who: string, name = who[0].toUpperCase() + who.slice(1)) {
  return m.session.signInWithIdentity("google", { subject: `sub-${who}`, email: `${who}@example.com`, emailVerified: true, name, picture: null });
}

test("the first account administers the app; new accounts only while sign-up is open", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  assert.equal(m.session.isAdmin(ana), true, "the first account is the administrator");
  assert.throws(() => sign(m, "bruno"), /no se pueden crear cuentas nuevas/, "sign-up starts closed");
  m.session.setSignupOpen(true);
  const bruno = sign(m, "bruno");
  assert.equal(m.session.isAdmin(bruno), false);
  sign(m, "carla");
  m.session.setSignupOpen(false);
  assert.throws(() => sign(m, "dario"), /no está autorizada/);
  assert.equal(sign(m, "bruno").id, bruno.id, "an existing account still comes in");
  // Only the administrator loads the services' keys (from this PC).
  const req = { headers: new Headers({ host: "localhost:3000" }) } as unknown as NextRequest;
  assert.equal(m.setup.setupInfo(req, bruno).allowed, false);
  assert.equal(m.setup.setupInfo(req, ana).allowed, true);
  assert.throws(() => m.mod.adminOverview(bruno), status(403));
  m.session.setSignupOpen(true);
});

test("usernames: automatic until chosen (never from the Google name), unique, changeable within the rules", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const bruno = sign(m, "bruno");
  const otraAna = sign(m, "anita", "Ána");
  const auto = m.social.usernameOf(ana);
  assert.match(auto, /^usuario\d*$/, "automatic, not taken from the Google account's name");
  assert.notEqual(m.social.usernameOf(otraAna), auto, "never the same as another");
  assert.equal(m.social.setUsername(ana, "ana"), "ana");
  assert.throws(() => m.social.setUsername(bruno, "ANA"), status(409));
  assert.throws(() => m.social.setUsername(bruno, "x"), status(400));
  assert.throws(() => m.social.setUsername(bruno, "admin"), status(400));
  assert.throws(() => m.social.setUsername(bruno, "bru no"), status(400));
  assert.equal(m.social.setUsername(bruno, "@Bruno.Dev"), "bruno.dev");
  assert.equal(m.people.publicProfile(ana, "@bruno.dev").id, bruno.id, "a profile is found by its @username");
  assert.deepEqual(
    m.people.searchPeople(ana, "@bruno").map((p) => p.username),
    ["bruno.dev"],
  );
});

test("a private profile: only name and photo until the owner accepts the request", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const bruno = sign(m, "bruno");
  const carla = sign(m, "carla");
  const folder = await m.ws.createFolder(ana, "Cuentos");
  const doc = await m.ws.createBlankDocument(ana, folder.id, "El primero");
  const secret = await m.ws.createFolder(ana, "Diario");
  const hidden = await m.ws.createBlankDocument(ana, secret.id, "Privadísimo");
  await m.people.setShelfFolders(ana, [folder.id]);
  m.people.setBio(ana, "Escribo cuentos");

  // Public: the shown folder and its documents, never the others.
  assert.deepEqual(m.people.shelf(bruno, ana.id).folders.map((f) => f.name), ["Cuentos"]);
  assert.equal((await m.people.showcaseContent(bruno, ana.id, doc.id)).title, "El primero");
  await assert.rejects(m.people.showcaseContent(bruno, ana.id, hidden.id), status(404));

  m.social.setPrivate(ana, true);
  const seen = m.people.publicProfile(bruno, ana.id);
  assert.equal(seen.canSee, false);
  assert.equal(seen.bio, "");
  assert.deepEqual(m.people.shelf(bruno, ana.id).folders, []);
  await assert.rejects(m.people.showcaseContent(bruno, ana.id, doc.id), status(404));
  assert.throws(() => m.people.followList(bruno, ana.id, "followers"), status(403));
  assert.throws(() => m.fc.addFavoriteComment(bruno, ana.id, doc.id, { body: "hola" }), status(404));

  const asked = m.people.follow(bruno, ana.id);
  assert.equal(asked.requested, true);
  assert.equal(asked.iFollow, false);
  assert.equal(m.people.publicProfile(ana, ana.id).pendingRequests, 1);
  m.people.answerRequest(ana, bruno.id, true);
  assert.equal(m.people.publicProfile(bruno, ana.id).canSee, true);
  assert.equal(m.people.publicProfile(bruno, ana.id).bio, "Escribo cuentos");
  assert.equal(m.people.shelf(bruno, ana.id).folders[0].documents[0].title, "El primero");

  m.people.follow(carla, ana.id);
  assert.throws(() => m.people.answerRequest(ana, "nadie-12345", true), status(404));
  m.social.setPrivate(ana, false);
  assert.equal(m.people.publicProfile(carla, ana.id).iFollow, true, "going public lets in who had asked");
  assert.equal(m.people.followRequests(ana).length, 0);
  await m.people.setShelfFolders(ana, []);
});

test("Biblioteca: the owner chooses which documents of a shown folder are seen (all by default)", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const bruno = sign(m, "bruno");
  const folder = await m.ws.createFolder(ana, "Facultad");
  const a = await m.ws.createBlankDocument(ana, folder.id, "Apunte 1");
  const b = await m.ws.createBlankDocument(ana, folder.id, "Apunte 2");
  await m.ws.createBlankDocument(ana, folder.id, "Apunte 3");
  await m.people.setShelfFolders(ana, [folder.id]);
  const titles = (viewer: typeof ana) => m.people.shelf(viewer, ana.id).folders[0].documents.map((d) => d.title);
  assert.deepEqual(titles(bruno), ["Apunte 1", "Apunte 2", "Apunte 3"], "all of them by default");
  assert.equal(m.people.shelf(ana, ana.id).folders[0].chosen, false);
  assert.equal(m.people.shelf(bruno, ana.id).folders[0].chosen, undefined, "only the owner sees whether they chose");

  const own = m.people.setShelfFolderDocs(ana, folder.id, [b.id, "no-existe", a.id]);
  assert.deepEqual(own.folders[0].documents.map((d) => d.title).sort(), ["Apunte 1", "Apunte 2"]);
  assert.equal(own.folders[0].chosen, true);
  assert.deepEqual(titles(bruno).sort(), ["Apunte 1", "Apunte 2"]);
  await assert.rejects(m.people.showcaseContent(bruno, ana.id, (await m.ws.createBlankDocument(ana, folder.id, "Nuevo")).id), status(404), "a new one isn't shown while she chose");
  // What goes to the cloud is the same.
  assert.deepEqual(m.people.profileSelection(ana).docs.map((d) => d.title).sort(), ["Apunte 1", "Apunte 2"]);

  m.people.setShelfFolderDocs(ana, folder.id, null);
  assert.equal(titles(bruno).length, 4, "back to all, also the new one");
  const diario = await m.ws.createFolder(ana, "Diario");
  assert.throws(() => m.people.setShelfFolderDocs(ana, diario.id, []), status(404), "only folders of the Biblioteca");
  assert.throws(() => m.people.setShelfFolderDocs(ana, folder.id, "x"), status(400));
  await m.people.setShelfFolders(ana, []);
});

test("blocking: both stop seeing each other, follows end, comments hide", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const bruno = sign(m, "bruno");
  const carla = sign(m, "carla");
  const folder = await m.ws.createFolder(ana, "Poemas");
  const doc = await m.ws.createBlankDocument(ana, folder.id, "Mar");
  await m.people.setShowcase(ana, [doc.id]);
  m.people.follow(bruno, ana.id);
  m.people.follow(ana, bruno.id);
  const c = m.fc.addFavoriteComment(bruno, ana.id, doc.id, { body: "Comentario de Bruno" });

  m.people.blockPerson(ana, bruno.id);
  assert.throws(() => m.people.publicProfile(bruno, ana.id), status(404), "the blocked one doesn't find the profile");
  assert.equal(m.people.publicProfile(ana, bruno.id).blockedByMe, true);
  assert.equal(m.people.publicProfile(ana, bruno.id).canSee, false);
  assert.equal(m.social.isFollowing(bruno.id, ana.id), false);
  assert.equal(m.social.isFollowing(ana.id, bruno.id), false);
  assert.throws(() => m.people.follow(bruno, ana.id), status(404));
  assert.deepEqual(m.people.searchPeople(bruno, "ana").filter((p) => p.id === ana.id), []);
  assert.ok(!m.fc.listFavoriteComments(carla, ana.id, doc.id).comments.some((x) => x.id === c.id), "comments of someone the owner blocked are hidden");
  assert.throws(() => m.fc.listFavoriteComments(bruno, ana.id, doc.id), status(404));

  m.people.unblockPerson(ana, bruno.id);
  assert.equal(m.people.publicProfile(bruno, ana.id).canSee, true);
  assert.ok(m.fc.listFavoriteComments(carla, ana.id, doc.id).comments.some((x) => x.id === c.id));
  assert.equal(m.social.isFollowing(bruno.id, ana.id), false, "unblocking doesn't bring the follows back");
});

test("reports reach the administrator, who can delete the comment or suspend the account", async () => {
  const m = await mods();
  const ana = sign(m, "ana");
  const bruno = sign(m, "bruno");
  const carla = sign(m, "carla");
  const folder = await m.ws.createFolder(ana, "Ensayos");
  const doc = await m.ws.createBlankDocument(ana, folder.id, "Sobre el tiempo");
  await m.people.setShowcase(ana, [doc.id]);
  const bad = m.fc.addFavoriteComment(carla, ana.id, doc.id, { body: "Comentario feo" });

  assert.throws(() => m.mod.report(bruno, { commentId: bad.id }), status(400), "a reason is required");
  const r = m.mod.report(bruno, { commentId: bad.id, reason: "acoso", details: "  insulta  " });
  assert.equal(m.mod.report(bruno, { commentId: bad.id, reason: "acoso" }).id, r.id, "the same report twice is one");
  assert.throws(() => m.mod.report(carla, { targetId: carla.id, reason: "spam" }), status(400));
  assert.throws(() => m.mod.listReports(bruno, "open"), status(403));
  const [seen] = m.mod.listReports(ana, "open").filter((x) => x.id === r.id);
  assert.equal(seen.comment?.body, "Comentario feo");
  assert.equal(seen.details, "insulta");
  assert.equal(seen.target.id, carla.id);

  m.mod.resolveReport(ana, r.id, { action: "delete-comment" });
  assert.ok(!m.fc.listFavoriteComments(bruno, ana.id, doc.id).comments.some((x) => x.id === bad.id));

  const session = m.session.createSession(carla.id, null);
  m.mod.report(bruno, { targetId: carla.id, reason: "spam" });
  m.mod.suspendAccount(ana, carla.id, "spam");
  assert.equal(m.session.userForSession(session.token), null, "a suspended account is signed out");
  assert.throws(() => sign(m, "carla"), status(403));
  assert.throws(() => m.people.publicProfile(bruno, carla.id), status(404));
  assert.equal(m.people.publicProfile(ana, carla.id).suspended, true, "the administrator still finds it");
  assert.deepEqual(m.people.searchPeople(bruno, "carla"), []);
  assert.equal(m.mod.listReports(ana, "open").filter((x) => x.target.id === carla.id).length, 0, "its open reports close");
  assert.throws(() => m.mod.suspendAccount(ana, ana.id, ""), status(400));
  assert.throws(() => m.mod.suspendAccount(bruno, ana.id, ""), status(403));

  m.mod.unsuspendAccount(ana, carla.id);
  assert.equal(sign(m, "carla").id, carla.id);
  assert.equal(m.people.publicProfile(bruno, carla.id).id, carla.id);
});
