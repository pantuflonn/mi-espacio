import "./setup";
import { test } from "node:test";
import assert from "node:assert/strict";

test("PIN: off by default, 4 to 8 numbers, kept hashed; asked again after the app reopens", async () => {
  const { db } = await import("../../src/server/db");
  const pin = await import("../../src/server/pin");
  const { upsertUser } = await import("../../src/server/session");
  const u = upsertUser("pin@example.com", "Pin", null);
  assert.equal(pin.pinEnabled(u.id), false, "off until turned on");
  assert.equal(pin.pinLocked(u.id), false);
  assert.throws(() => pin.savePin(u.id, "123"), "3 numbers: too short");
  assert.throws(() => pin.savePin(u.id, "123456789"), "9 numbers: too long");
  assert.throws(() => pin.savePin(u.id, "12ab"), "only numbers");
  pin.savePin(u.id, "4826");
  const raw = (db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'security.pin'").get(u.id) as { value: string }).value;
  assert.ok(raw.startsWith("scrypt:") && !raw.includes("4826"), "hashed, never the PIN itself");
  assert.equal(pin.pinLocked(u.id), false, "whoever set it just typed it");
  pin.lockAgain(u.id); // the app closed and opened again
  assert.equal(pin.pinLocked(u.id), true);
  assert.deepEqual(pin.checkPin(u.id, "0000"), { ok: false, waitSeconds: 0, left: 4 });
  assert.equal(pin.pinLocked(u.id), true);
  assert.deepEqual(pin.checkPin(u.id, "4826"), { ok: true });
  assert.equal(pin.pinLocked(u.id), false, "right PIN: open until the app closes");
  pin.removePin(u.id);
  assert.equal(pin.pinEnabled(u.id), false);
});

test("PIN: after 5 wrong in a row it waits (30 s, then double), even for the right one", async () => {
  const pin = await import("../../src/server/pin");
  const { upsertUser } = await import("../../src/server/session");
  const u = upsertUser("pin2@example.com", "Pin2", null);
  pin.savePin(u.id, "13579");
  pin.lockAgain(u.id);
  const t0 = 1_000_000;
  for (let i = 1; i <= 4; i++) assert.deepEqual(pin.checkPin(u.id, "11111", t0), { ok: false, waitSeconds: 0, left: 5 - i });
  assert.deepEqual(pin.checkPin(u.id, "11111", t0), { ok: false, waitSeconds: 30, left: 0 });
  assert.equal(pin.checkPin(u.id, "13579", t0 + 10_000).ok, false, "while waiting, not even the right one");
  for (let i = 0; i < 5; i++) pin.checkPin(u.id, "22222", t0 + 31_000);
  assert.equal((pin.checkPin(u.id, "13579", t0 + 31_000) as { waitSeconds: number }).waitSeconds, 60, "second wait: a minute");
  assert.deepEqual(pin.checkPin(u.id, "13579", t0 + 92_000), { ok: true });
});

test("PIN: the important changes ask for it; only the lock screen works while locked", async () => {
  const pin = await import("../../src/server/pin");
  const { requirePinFor } = await import("../../src/server/pin-guard");
  const { upsertUser } = await import("../../src/server/session");
  const u = upsertUser("pin3@example.com", "Pin3", null);
  requirePinFor(u.id, undefined); // no PIN: nothing to ask
  pin.savePin(u.id, "2468");
  assert.throws(() => requirePinFor(u.id, undefined), (e: { code?: string }) => e.code === "pin_required");
  assert.throws(() => requirePinFor(u.id, "1111"), (e: { code?: string; status?: number }) => e.code === "pin_wrong" && e.status === 403);
  requirePinFor(u.id, "2468");
  for (const open of ["/api/pin", "/api/session", "/api/escritorio/listo", "/api/health", "/api/cuentas", "/api/social/start"]) assert.ok(pin.openWhileLocked(open), open);
  for (const closed of ["/api/folders", "/api/documents/x/content", "/api/profile", "/api/account", "/api/pinx"]) assert.ok(!pin.openWhileLocked(closed), closed);
});

test("without a choice yet, the theme follows the system", async () => {
  const { themeOf, setTheme } = await import("../../src/server/profile");
  const { themeFromCookie } = await import("../../src/server/theme");
  const { upsertUser } = await import("../../src/server/session");
  const u = upsertUser("tema@example.com", "Tema", null);
  assert.equal(themeOf(u), "system");
  assert.equal(themeFromCookie(undefined), "system");
  assert.equal(themeFromCookie("light"), "light");
  setTheme(u, "light");
  assert.equal(themeOf(u), "light", "a chosen light stays light");
});
