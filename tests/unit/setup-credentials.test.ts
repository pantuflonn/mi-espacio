/**
 * Conexiones › Configurar: the pasted Google and Discord credentials are checked and written to
 * `.env.local`, keeping what was already there; only on this PC (local mode, no accounts).
 */
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";

process.env.STORAGE_MODE = "local";
process.env.LOGIN = "off";
delete process.env.MI_ESPACIO_SUPERVISED;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mi-espacio-env-"));
fs.writeFileSync(path.join(dir, ".env.local"), "STORAGE_MODE=local\n# mi comentario\nGOOGLE_CLIENT_ID=viejo.apps.googleusercontent.com\n");
process.chdir(dir);

function req(host: string): NextRequest {
  return { headers: new Headers({ host }) } as unknown as NextRequest;
}

test("Google: valid credentials are written to .env.local with LOGIN=off, keeping the rest", async () => {
  const { saveCredentials } = await import("../../src/server/setup");
  const r = saveCredentials(req("localhost:3000"), {
    service: "google",
    clientId: " 123456789012-abcdefghij0123456789.apps.googleusercontent.com ",
    clientSecret: "GOCSPX-abcdefghijklmnop1234",
  });
  assert.equal(r.restarting, false, "not under the supervisor: no restart");
  const env = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
  assert.match(env, /^STORAGE_MODE=local$/m);
  assert.match(env, /^# mi comentario$/m);
  assert.match(env, /^GOOGLE_CLIENT_ID=123456789012-abcdefghij0123456789\.apps\.googleusercontent\.com$/m);
  assert.equal(env.match(/GOOGLE_CLIENT_ID=/g)?.length, 1, "replaced, not duplicated");
  assert.match(env, /^GOOGLE_CLIENT_SECRET=GOCSPX-abcdefghijklmnop1234$/m);
  assert.match(env, /^LOGIN=off$/m);
});

test("Discord: valid credentials are added", async () => {
  const { saveCredentials } = await import("../../src/server/setup");
  saveCredentials(req("127.0.0.1:3000"), { service: "discord", clientId: "123456789012345678", clientSecret: "abcdefghijklmnopqrstuvwxyz012345" });
  const env = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
  assert.match(env, /^DISCORD_CLIENT_ID=123456789012345678$/m);
  assert.match(env, /^DISCORD_CLIENT_SECRET=abcdefghijklmnopqrstuvwxyz012345$/m);
});

test("invalid values, other services, line breaks and other hosts are refused without writing", async () => {
  const { saveCredentials } = await import("../../src/server/setup");
  const before = fs.readFileSync(path.join(dir, ".env.local"), "utf8");
  const bad: unknown[] = [
    { service: "google", clientId: "esto-no-es-un-id", clientSecret: "x" },
    { service: "google", clientId: "1234567-abcdefgh.apps.googleusercontent.com", clientSecret: "GOCSPX-abc\nLOGIN=google" },
    { service: "discord", clientId: "12ab", clientSecret: "abcdefghijklmnopqrstuvwxyz012345" },
    { service: "steam", clientId: "1", clientSecret: "2" },
  ];
  for (const body of bad) assert.throws(() => saveCredentials(req("localhost:3000"), body), (e: { status?: number }) => e.status === 400);
  assert.throws(
    () => saveCredentials(req("mi-espacio.ejemplo.com"), { service: "discord", clientId: "123456789012345678", clientSecret: "abcdefghijklmnopqrstuvwxyz012345" }),
    (e: { status?: number }) => e.status === 403,
  );
  assert.equal(fs.readFileSync(path.join(dir, ".env.local"), "utf8"), before, "nothing written");
});
