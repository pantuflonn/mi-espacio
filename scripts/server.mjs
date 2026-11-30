// The app's supervisor for everyday use (started by scripts/launch.mjs; you don't run it by hand).
//
// - Runs the production server (`next start`), not the development one: no red error screens,
//   no hot reload, much less memory.
// - Listens only on 127.0.0.1: other computers on the network can't reach it.
// - Rebuilds first (`next build`) when the code changed since the last build.
// - Restarts the server if it stops, crashes or stops answering /api/health.
// - Keeps a log in data/logs/server.log (and the previous one in server.1.log).
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(ROOT, "package.json"));
const NEXT = require.resolve("next/dist/bin/next");
const PORT = Number(process.env.PORT ?? 3000);
const HOST = "127.0.0.1";
const LOGS = path.join(ROOT, "data", "logs");
const LOG_FILE = path.join(LOGS, "server.log");
const PID_FILE = path.join(ROOT, "data", "server.pid");
const local = process.argv.includes("--local");

fs.mkdirSync(LOGS, { recursive: true });
try {
  if (fs.statSync(LOG_FILE).size > 5 * 1024 * 1024) fs.renameSync(LOG_FILE, path.join(LOGS, "server.1.log"));
} catch {}
const out = fs.createWriteStream(LOG_FILE, { flags: "a" });
const log = (msg) => out.write(`[${new Date().toLocaleString("es-AR")}] ${msg}\n`);

const env = {
  ...process.env,
  NODE_ENV: "production",
  NODE_NO_WARNINGS: "1",
  PORT: String(PORT),
  HOSTNAME: HOST,
  ...(local ? { STORAGE_MODE: "local" } : {}),
  // Local mode has no sign-in; it is allowed in production only because the server listens on 127.0.0.1.
  ALLOW_LOCAL_MODE: "1",
  // The app may stop itself to apply new settings (Conexiones › Configurar): this supervisor starts it again.
  MI_ESPACIO_SUPERVISED: "1",
};

function newestMtime(p) {
  let st;
  try {
    st = fs.statSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.mtimeMs;
  let max = 0;
  for (const name of fs.readdirSync(p)) max = Math.max(max, newestMtime(path.join(p, name)));
  return max;
}

function needsBuild() {
  let built;
  try {
    built = fs.statSync(path.join(ROOT, ".next", "BUILD_ID")).mtimeMs;
  } catch {
    return true;
  }
  // public/ too: Next serves only the files that were there when it built (a new WordCraft, say).
  const sources = ["src", "public", "next.config.ts", "package.json", "package-lock.json", "tsconfig.json"].map((p) => newestMtime(path.join(ROOT, p)));
  return Math.max(...sources) > built;
}

function run(args, label) {
  return new Promise((resolve) => {
    log(`${label}: next ${args.join(" ")}`);
    const child = spawn(process.execPath, [NEXT, ...args], { cwd: ROOT, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => out.write(d));
    child.stderr.on("data", (d) => out.write(d));
    child.on("exit", (code, signal) => resolve({ code, signal, child }));
    run.current = child;
  });
}

async function healthy() {
  try {
    const res = await fetch(`http://${HOST}:${PORT}/api/health`, { signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}

let stopping = false;
function stop() {
  stopping = true;
  log("deteniendo");
  try {
    run.current?.kill();
  } catch {}
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch {}
  setTimeout(() => process.exit(0), 1500);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("SIGBREAK", stop);

async function main() {
  fs.writeFileSync(PID_FILE, String(process.pid));
  log(`supervisor iniciado (pid ${process.pid}, ${local ? "modo local" : "modo según .env"}, http://localhost:${PORT})`);
  let failures = 0;
  while (!stopping) {
    if (needsBuild()) {
      // The service worker (documents kept on each person's PC) is bundled apart from Next.
      try {
        const { buildServiceWorker } = await import("./build-sw.mjs");
        const sw = await buildServiceWorker();
        if (sw.changed) log("service worker actualizado (public/sw.js)");
      } catch (e) {
        log(`no se pudo generar public/sw.js: ${e?.message ?? e}`);
      }
      const build = await run(["build"], "compilando (hay cambios en el código)");
      if (build.code !== 0) {
        log(`la compilación falló (código ${build.code}); se reintenta en 60 s. Revisá los errores de arriba.`);
        await sleep(60_000);
        continue;
      }
    }
    const started = Date.now();
    let watchdog;
    const server = run(["start", "-H", HOST, "-p", String(PORT)], "iniciando servidor");
    // Watchdog: three failed health checks in a row (90 s) means the server hung: restart it.
    let misses = 0;
    watchdog = setInterval(async () => {
      if (Date.now() - started < 30_000) return;
      if (await healthy()) misses = 0;
      else if (++misses >= 3) {
        log("el servidor no responde: reiniciando");
        try {
          run.current?.kill();
        } catch {}
      }
    }, 30_000);
    const { code, signal } = await server;
    clearInterval(watchdog);
    if (stopping) break;
    const ranFor = Date.now() - started;
    failures = ranFor > 60_000 ? 0 : failures + 1;
    const wait = Math.min(30_000, 1000 * 2 ** Math.min(failures, 5));
    log(`el servidor se detuvo (código ${code ?? signal}); se reinicia en ${Math.round(wait / 1000)} s`);
    await sleep(wait);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

main().catch((e) => {
  log(`error del supervisor: ${e?.stack ?? e}`);
  process.exit(1);
});
