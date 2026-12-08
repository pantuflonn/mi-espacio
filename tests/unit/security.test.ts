import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

test("OAuth tokens are encrypted with AES-256-GCM and tampering is detected", async () => {
  const { encryptSecret, decryptSecret } = await import("../../src/server/crypto");
  const sealed = encryptSecret("1//refresh-token-secreto");
  assert.ok(!sealed.includes("refresh-token-secreto"));
  assert.notEqual(sealed, encryptSecret("1//refresh-token-secreto"), "random IV per encryption");
  assert.equal(decryptSecret(sealed), "1//refresh-token-secreto");
  const parts = sealed.split(".");
  const ct = Buffer.from(parts[3], "base64url");
  ct[0] ^= 1;
  parts[3] = ct.toString("base64url");
  assert.throws(() => decryptSecret(parts.join(".")));
});

test("PKCE challenge is the S256 of the verifier", async () => {
  const { pkcePair } = await import("../../src/server/crypto");
  const { verifier, challenge } = pkcePair();
  assert.ok(verifier.length >= 43);
  assert.equal(challenge, crypto.createHash("sha256").update(verifier).digest("base64url"));
});

test("return paths after sign-in stay on this site", async () => {
  const { safeReturnTo } = await import("../../src/server/google/oauth");
  assert.equal(safeReturnTo("/carpeta/abc"), "/carpeta/abc");
  assert.equal(safeReturnTo("https://evil.example"), "/");
  assert.equal(safeReturnTo("//evil.example/x"), "/");
  assert.equal(safeReturnTo("/\\evil.example"), "/");
  assert.equal(safeReturnTo(undefined), "/");
});

test("sessions: stored hashed, expire, and only the owner account may sign in", async () => {
  const { db } = await import("../../src/server/db");
  const s = await import("../../src/server/session");
  assert.equal(s.isEmailAllowed("primero@example.com"), true, "no owner yet");
  s.claimOwnerIfUnset("Primero@Example.com");
  assert.equal(s.isEmailAllowed("primero@example.com"), true);
  assert.equal(s.isEmailAllowed("otro@example.com"), false, "a second account is refused");
  const user = s.upsertUser("primero@example.com", "Primero", null);
  const { token } = s.createSession(user.id, "test");
  const stored = db().prepare("SELECT token_hash FROM sessions").all() as { token_hash: string }[];
  assert.ok(stored.every((r) => r.token_hash !== token), "the raw token is never stored");
  assert.equal(s.userForSession(token)?.email, "primero@example.com");
  assert.equal(s.userForSession("forged"), null);
  db().prepare("UPDATE sessions SET expires_at = 1").run();
  assert.equal(s.userForSession(token), null, "expired sessions are refused");
});

test("OAuth state works once and only for ten minutes", async () => {
  const { db } = await import("../../src/server/db");
  const o = await import("../../src/server/google/oauth");
  // Signing in asks only who you are; Drive is a separate consent.
  const login = new URL(o.authorizationUrl("login", null));
  assert.equal(login.searchParams.get("scope"), "openid email profile");
  assert.equal(login.searchParams.get("access_type"), null, "signing in keeps no token");
  assert.equal(login.searchParams.get("prompt"), "select_account");
  assert.ok((login.searchParams.get("nonce") ?? "").length >= 24);
  assert.equal(o.consumeState(login.searchParams.get("state")!)?.nonce, login.searchParams.get("nonce"));
  const url = new URL(o.authorizationUrl("drive", null, undefined, "/ajustes"));
  assert.equal(url.searchParams.get("scope"), "openid email https://www.googleapis.com/auth/drive.file");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("access_type"), "offline");
  const state = url.searchParams.get("state")!;
  const first = o.consumeState(state);
  assert.equal(first?.kind, "drive");
  assert.equal(first?.returnTo, "/ajustes");
  assert.equal(o.consumeState(state), null, "replay refused");
  const late = new URL(o.authorizationUrl("gmail", null)).searchParams.get("state")!;
  db().prepare("UPDATE oauth_states SET created_at = 0").run();
  assert.equal(o.consumeState(late), null, "stale state refused");
  assert.equal(new URL(o.authorizationUrl("gmail", null)).searchParams.get("scope"), "openid email https://www.googleapis.com/auth/gmail.send");
});

test("access tokens are refreshed on expiry; a revoked grant asks to reconnect", async () => {
  const { db } = await import("../../src/server/db");
  const s = await import("../../src/server/session");
  const o = await import("../../src/server/google/oauth");
  const user = s.upsertUser("refresh@example.com", "R", null);
  o.storeGrant(user.id, "drive", { access_token: "old", refresh_token: "r1", expires_in: -10, scope: "x", token_type: "Bearer" }, "refresh@example.com");
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    calls++;
    const body = new URLSearchParams(String(init.body));
    assert.equal(body.get("grant_type"), "refresh_token");
    assert.equal(body.get("refresh_token"), "r1");
    return new Response(JSON.stringify({ access_token: "nuevo", expires_in: 3600, scope: "x", token_type: "Bearer" }), { status: 200 });
  }) as typeof fetch;
  try {
    const [a, b] = await Promise.all([o.accessToken(user.id, "drive"), o.accessToken(user.id, "drive")]);
    assert.equal(a, "nuevo");
    assert.equal(b, "nuevo");
    assert.equal(calls, 1, "concurrent requests share one refresh");
    assert.equal(await o.accessToken(user.id, "drive"), "nuevo");
    assert.equal(calls, 1, "a valid token is reused");
    db().prepare("UPDATE google_grants SET access_expires_at = 0").run();
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as unknown as typeof fetch;
    await assert.rejects(o.accessToken(user.id, "drive"), (e: any) => e.status === 401 && e.code === "google_reauth");
    assert.equal(o.grantInfo(user.id, "drive").connected, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the page may play videos from this site and from a file just chosen (blob:), and nothing else", async () => {
  const { default: config } = await import("../../next.config");
  const rules = await config.headers!();
  const csp = rules[0].headers.find((h) => h.key === "Content-Security-Policy")!.value;
  const media = csp.split(";").map((d) => d.trim()).find((d) => d.startsWith("media-src"));
  assert.equal(media, "media-src 'self' blob:");
});
