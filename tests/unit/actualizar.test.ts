/**
 * escritorio/actualizar.js: what Ajustes › Acerca de shows (searching, up to date, downloading, ready)
 * and «Actualizar ahora», with a fake electron-updater (no Electron needed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { crearActualizador, explicar } = require("../../escritorio/actualizar.js") as {
  crearActualizador: (o: Record<string, unknown>) => {
    iniciar(): void;
    detener(): void;
    buscar(): Promise<Record<string, unknown>>;
    instalar(): Record<string, unknown>;
    estado(): Record<string, unknown>;
  };
  explicar: (e: unknown) => string;
};

class FakeUpdater extends EventEmitter {
  logger: unknown = null;
  checks = 0;
  installs: [boolean, boolean][] = [];
  /** What the next check does: emit these events, in order. */
  next: [string, unknown?][] = [["update-not-available"]];
  fail: Error | null = null;
  async checkForUpdatesAndNotify() {
    this.checks++;
    this.emit("checking-for-update");
    if (this.fail) throw this.fail;
    for (const [ev, arg] of this.next) this.emit(ev, arg);
    return { updateInfo: {} };
  }
  quitAndInstall(silent: boolean, runAfter: boolean) {
    this.installs.push([silent, runAfter]);
  }
}

function make(fake: FakeUpdater | null, extra: Record<string, unknown> = {}) {
  const sent: Record<string, unknown>[] = [];
  let quitting = false;
  const a = crearActualizador({
    version: "0.3.9",
    nombre: "Miiseik",
    habilitado: !!fake,
    cargar: () => fake,
    log: () => undefined,
    avisar: (e: Record<string, unknown>) => sent.push(e),
    antesDeInstalar: () => {
      quitting = true;
    },
    ...extra,
  });
  return { a, sent, quitting: () => quitting };
}

test("without the updater (dev copy) it only says the version", async () => {
  const { a } = make(null);
  assert.equal(a.estado().estado, "sin-actualizador");
  assert.equal(a.estado().version, "0.3.9");
  assert.equal((await a.buscar()).estado, "sin-actualizador");
  assert.equal(a.instalar().estado, "sin-actualizador");
});

test("searching and finding nothing: up to date, with the time it checked", async () => {
  const fake = new FakeUpdater();
  const { a, sent } = make(fake);
  const r = await a.buscar();
  assert.equal(r.estado, "al-dia");
  assert.ok(typeof r.revisado === "number");
  assert.ok(sent.some((s) => s.estado === "buscando"), "the window heard «buscando»");
});

test("a new version downloads in the background and stays ready, without installing by itself", async () => {
  const fake = new FakeUpdater();
  fake.next = [["update-available", { version: "0.4.0" }], ["download-progress", { percent: 41.6 }], ["update-downloaded", { version: "0.4.0" }]];
  const { a, sent } = make(fake);
  await a.buscar();
  assert.ok(sent.some((s) => s.estado === "descargando" && s.progreso === 42), "progress is shown rounded");
  assert.equal(a.estado().estado, "lista");
  assert.equal(a.estado().nueva, "0.4.0");
  assert.equal(fake.installs.length, 0, "it doesn't close the app on its own");
  // Searching again with one ready does nothing.
  await a.buscar();
  assert.equal(fake.checks, 1);
});

test("«Actualizar ahora» with the version ready: closes, installs silently and opens again", async () => {
  const fake = new FakeUpdater();
  fake.next = [["update-available", { version: "0.4.0" }], ["update-downloaded", { version: "0.4.0" }]];
  const { a, quitting } = make(fake);
  await a.buscar();
  assert.equal(a.instalar().estado, "instalando");
  assert.deepEqual(fake.installs, [[true, true]]);
  assert.ok(quitting(), "main.js knows the app is closing");
});

test("«Actualizar ahora» while it still downloads: installs as soon as it finishes", async () => {
  const fake = new FakeUpdater();
  fake.next = [["update-available", { version: "0.4.0" }], ["download-progress", { percent: 10 }]];
  const { a } = make(fake);
  await a.buscar();
  assert.equal(a.estado().estado, "descargando");
  assert.equal(a.instalar().instalarAlTerminar, true);
  assert.equal(fake.installs.length, 0);
  fake.emit("update-downloaded", { version: "0.4.0" });
  assert.deepEqual(fake.installs, [[true, true]]);
});

test("«Actualizar ahora» when there turns out to be nothing new doesn't leave an install pending", async () => {
  const fake = new FakeUpdater();
  const { a } = make(fake);
  a.instalar();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(a.estado().estado, "al-dia");
  assert.equal(a.estado().instalarAlTerminar, false);
  // A later automatic search that finds one doesn't close the app.
  fake.next = [["update-available", { version: "0.4.0" }], ["update-downloaded", { version: "0.4.0" }]];
  await a.buscar();
  assert.equal(a.estado().estado, "lista");
  assert.equal(fake.installs.length, 0);
});

test("without internet: an error in words, and a ready version isn't lost by a later error", async () => {
  const fake = new FakeUpdater();
  fake.fail = new Error("net::ERR_INTERNET_DISCONNECTED");
  const { a } = make(fake);
  const r = await a.buscar();
  assert.equal(r.estado, "error");
  assert.equal(r.error, "No hay conexión a internet.");
  fake.fail = null;
  fake.next = [["update-available", { version: "0.4.0" }], ["update-downloaded", { version: "0.4.0" }]];
  await a.buscar();
  assert.equal(a.estado().estado, "lista");
  fake.emit("error", new Error("net::ERR_NETWORK_CHANGED"));
  assert.equal(a.estado().estado, "lista");
});

test("errors in words", () => {
  assert.equal(explicar(new Error("getaddrinfo ENOTFOUND github.com")), "No hay conexión a internet.");
  assert.match(explicar(new Error("HttpError: 404 Not Found latest.yml")), /Todavía no hay una versión/);
  assert.match(explicar(new Error("something else")), /No se pudo buscar/);
});
