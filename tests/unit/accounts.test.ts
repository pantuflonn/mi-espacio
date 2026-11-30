// Local mode with Google configured: accounts on, as when the user sets up Google later.
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
process.env.ALLOWED_EMAILS = "ana@example.com,bruno@example.com";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const idToken = (claims: Record<string, unknown>) => `${b64({ alg: "RS256" })}.${b64(claims)}.sig`;
const good = (over: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: "test-client",
  sub: "sub-ana",
  email: "ana@example.com",
  email_verified: true,
  name: "Ana",
  nonce: "n-1",
  exp: Math.floor(Date.now() / 1000) + 600,
  ...over,
});

test("Google's ID token: audience, issuer, expiry, nonce and identifier are checked", async () => {
  const { identityFromIdToken } = await import("../../src/server/google/oauth");
  const ok = identityFromIdToken(idToken(good()), "n-1");
  assert.deepEqual([ok.subject, ok.email, ok.emailVerified, ok.name], ["sub-ana", "ana@example.com", true, "Ana"]);
  assert.throws(() => identityFromIdToken(idToken(good({ aud: "other-app" })), "n-1"), /otra aplicación/);
  assert.throws(() => identityFromIdToken(idToken(good({ iss: "https://evil.example" })), "n-1"), /Google/);
  assert.throws(() => identityFromIdToken(idToken(good({ exp: Math.floor(Date.now() / 1000) - 3600 })), "n-1"), /venció/);
  assert.throws(() => identityFromIdToken(idToken(good()), "otro-nonce"), /no corresponde/);
  assert.throws(() => identityFromIdToken(idToken(good({ sub: "" })), "n-1"), /identificador/);
  assert.throws(() => identityFromIdToken(undefined, "n-1"), /id_token/);
});

test("the first account to sign in keeps the documents already on this PC; others start empty", async () => {
  const { localUser, signInWithIdentity, identitiesOf } = await import("../../src/server/session");
  const { createFolder, listFolders } = await import("../../src/server/workspace");
  const local = localUser();
  await createFolder(local, "Apuntes de antes");
  const ana = signInWithIdentity("google", { subject: "sub-ana", email: "Ana@Example.com", emailVerified: true, name: "Ana", picture: null });
  assert.equal(ana.id, local.id, "the PC's user became Ana's account");
  assert.equal(ana.email, "ana@example.com");
  assert.deepEqual(listFolders(ana, "manual").map((f) => f.name), ["Apuntes de antes"]);
  assert.deepEqual(identitiesOf(ana.id).map((i) => i.provider), ["google"]);

  const bruno = signInWithIdentity("google", { subject: "sub-bruno", email: "bruno@example.com", emailVerified: true, name: "Bruno", picture: null });
  assert.notEqual(bruno.id, ana.id);
  assert.deepEqual(listFolders(bruno, "manual"), [], "a second account never sees the first one's folders");

  // The same Google account again (its `sub`), with another name in Google: still the same account.
  const again = signInWithIdentity("google", { subject: "sub-ana", email: "ana@example.com", emailVerified: true, name: "Ana María", picture: null });
  assert.equal(again.id, ana.id);
  assert.equal(again.name, "Ana María");
  // An allow-list is by email: if the Google account's email changes to one not on it, it's refused.
  assert.throws(() => signInWithIdentity("google", { subject: "sub-ana", email: "ana.nueva@example.com", emailVerified: true, name: "Ana", picture: null }), /no está autorizada/);
});

test("accounts not allowed or without a verified email can't sign in", async () => {
  const { signInWithIdentity } = await import("../../src/server/session");
  assert.throws(() => signInWithIdentity("google", { subject: "sub-x", email: "intruso@example.com", emailVerified: true, name: "X", picture: null }), /no está autorizada/);
  assert.throws(() => signInWithIdentity("google", { subject: "sub-y", email: "bruno@example.com", emailVerified: false, name: "Y", picture: null }), /verificado/);
});

test("sessions: listed per account, closed one by one or all the others", async () => {
  const { createSession, listSessions, destroySessionById, destroyOtherSessions, signInWithIdentity, userForSession } = await import("../../src/server/session");
  const bruno = signInWithIdentity("google", { subject: "sub-bruno", email: "bruno@example.com", emailVerified: true, name: "Bruno", picture: null });
  const a = createSession(bruno.id, "Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537 Edg/130");
  const b = createSession(bruno.id, "Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537");
  const c = createSession(bruno.id, null);
  const list = listSessions(bruno.id, a.token);
  assert.equal(list.length, 3);
  assert.equal(list.filter((s) => s.current).length, 1);
  assert.ok(list.some((s) => s.device === "Edge en Windows"));
  assert.ok(list.some((s) => s.device === "Chrome en Android"));
  const other = list.find((s) => !s.current)!;
  assert.equal(destroySessionById("someone-else", other.id), false, "an id alone can't close another account's session");
  assert.equal(destroySessionById(bruno.id, other.id), true);
  assert.equal(destroyOtherSessions(bruno.id, a.token), 1);
  assert.ok(userForSession(a.token));
  assert.equal(userForSession(b.token), null);
  assert.equal(userForSession(c.token), null);
});
