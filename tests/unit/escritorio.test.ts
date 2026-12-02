/**
 * The desktop app: it opens directly (LOGIN=off) even on a PC that used Google sign-in before, with
 * that person's account still shown as theirs; keeps its settings outside the program's folder, and
 * sends connections that finish in the browser to a "go back to the app" page.
 */
process.env.STORAGE_MODE = "local";
process.env.ALLOW_LOCAL_MODE = "1";
// The desktop app opens directly (no sign-in), even with Google configured for Drive and Gmail.
process.env.LOGIN = "off";
delete process.env.MI_ESPACIO_SUPERVISED;
process.env.ALLOWED_EMAILS = "ana@example.com,bruno@example.com";
import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { NextRequest } from "next/server";

test("accounts turned off: the PC's only account keeps its documents", async () => {
  const { localUser, signInWithIdentity } = await import("../../src/server/session");
  const { createFolder, listFolders } = await import("../../src/server/workspace");
  // Used with Google sign-in first: the account owns the documents.
  const ana = signInWithIdentity("google", { subject: "sub-ana", email: "ana@example.com", emailVerified: true, name: "Ana", picture: null });
  await createFolder(ana, "Facultad");
  // Then the app opens without signing in: the person using the PC is still Ana.
  const local = localUser();
  assert.equal(local.id, ana.id);
  assert.deepEqual(listFolders(local, "manual").map((f) => f.name), ["Facultad"]);
});

test("desktop app: it opens directly, and the PC's only account still shows as the person's account", async () => {
  process.env.MI_ESPACIO_ESCRITORIO = "1";
  try {
    const { localUser } = await import("../../src/server/session");
    const { sessionDTO } = await import("../../src/server/server-user");
    const s = sessionDTO(localUser());
    assert.equal(s.login, "none", "no sign-in screen");
    assert.equal(s.desktop, true);
    assert.equal(s.account, true, "but it is Ana's account: email, profile, people");
    assert.equal(s.user.email, "ana@example.com");
    const { GET } = await import("../../src/app/api/account/route");
    const req = { method: "GET", headers: new Headers(), nextUrl: new URL("http://localhost:47100/api/account") } as unknown as NextRequest;
    // The desktop app is used with the Google account: before entering, only the entrance answers.
    assert.equal(s.cloud.required, true);
    const before = await GET(req, undefined as never);
    assert.equal(before.status, 401);
    assert.equal(((await before.json()) as { error: string }).error, "signin_required");
    const { saveConnection, deleteConnection } = await import("../../src/server/connections/store");
    saveConnection(localUser().id, "miiseik", { accountId: "11111111-1111-4111-8111-111111111111", accountName: "ana@example.com", tokens: { access: "a", refresh: "r", expiresIn: 3600 } });
    const account = (await (await GET(req, undefined as never)).json()) as { email: string | null; login: string };
    assert.equal(account.email, "ana@example.com", "Ajustes › Cuenta shows the email");
    deleteConnection(localUser().id, "miiseik");
    // Google's sign-in would finish in the browser and leave the session there, not in the app.
    const { enableGoogleLogin } = await import("../../src/server/setup");
    assert.throws(() => enableGoogleLogin(req, localUser()), /ya se abre con tu cuenta/);
  } finally {
    delete process.env.MI_ESPACIO_ESCRITORIO;
  }
});

test("with more than one account on the PC, opening directly uses its own empty user", async () => {
  const { localUser, signInWithIdentity } = await import("../../src/server/session");
  const { listFolders } = await import("../../src/server/workspace");
  const bruno = signInWithIdentity("google", { subject: "sub-bruno", email: "bruno@example.com", emailVerified: true, name: "Bruno", picture: null });
  const local = localUser();
  assert.notEqual(local.id, bruno.id);
  assert.equal(local.email, "local@localhost");
  assert.deepEqual(listFolders(local, "manual"), [], "nobody else's folders");
  assert.equal(localUser().id, local.id, "and it stays the same user");
  const { sessionDTO } = await import("../../src/server/server-user");
  assert.equal(sessionDTO(local).account, false, "«Usuario local» has no account of its own");
});

test("settings written from Conexiones go to MI_ESPACIO_ENV_FILE when the desktop app sets it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mi-espacio-ajustes-"));
  const file = path.join(dir, "ajustes.env");
  fs.writeFileSync(file, "APP_URL=http://localhost:47100\n");
  process.env.MI_ESPACIO_ENV_FILE = file;
  const elsewhere = fs.mkdtempSync(path.join(os.tmpdir(), "mi-espacio-cwd-"));
  process.chdir(elsewhere);
  const { saveCredentials } = await import("../../src/server/setup");
  const req = { headers: new Headers({ host: "localhost:47100" }) } as unknown as NextRequest;
  saveCredentials(req, { service: "discord", clientId: "123456789012345678", clientSecret: "abcdefghijklmnopqrstuvwxyz012345" });
  const env = fs.readFileSync(file, "utf8");
  assert.match(env, /^APP_URL=http:\/\/localhost:47100$/m, "kept what was there");
  assert.match(env, /^DISCORD_CLIENT_ID=123456789012345678$/m);
  assert.equal(fs.existsSync(path.join(elsewhere, ".env.local")), false, "nothing written in the program's folder");
  delete process.env.MI_ESPACIO_ENV_FILE;
});

test("desktop app: a connection finished in the browser goes to the 'go back to the app' page", async () => {
  const { desktopDoneUrl, isDesktop } = await import("../../src/server/escritorio");
  assert.equal(isDesktop(), false);
  process.env.MI_ESPACIO_ESCRITORIO = "1";
  assert.equal(isDesktop(), true);
  assert.equal(desktopDoneUrl("drive"), "/api/escritorio/listo?servicio=drive");
  assert.equal(desktopDoneUrl("discord", "Cancelaste el permiso."), "/api/escritorio/listo?servicio=discord&error=Cancelaste+el+permiso.");
  const { GET } = await import("../../src/app/api/escritorio/listo/route");
  const page = await GET({ nextUrl: new URL("http://localhost/api/escritorio/listo?servicio=drive") } as unknown as NextRequest).text();
  assert.match(page, /Google Drive quedó conectado/);
  const bad = await GET({ nextUrl: new URL("http://localhost/api/escritorio/listo?servicio=steam&error=%3Cscript%3Ex") } as unknown as NextRequest).text();
  assert.match(bad, /No se pudo conectar/);
  assert.doesNotMatch(bad, /<script>x/, "the message is escaped");
  delete process.env.MI_ESPACIO_ESCRITORIO;
});
