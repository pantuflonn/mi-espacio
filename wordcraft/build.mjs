// Builds WordCraft's web app with this app's patches and installs it into public/wordcraft.
// Works on Windows, macOS and Linux with Node alone: no bash and no git (it downloads the tagged
// source from GitHub and applies the patches itself).
//
//   npm run wordcraft:build                    build the pinned version and install it
//   npm run wordcraft:build -- --sin-instalar  build only (the result stays in wordcraft/build/dist)
//
//   patches/0001-host-autosave.patch  AutoSave by the hosting page (data-autosave / autosave=),
//                                     wordcraft:flush, wordcraft:theme, wordcraft:viewonly (read-only
//                                     documents), one document per editor, data-author in page host
//                                     mode, and the Spanish spelling dictionaries embedded
//   patches/0002-craft-i18n-es.patch  the Spanish text of the one new interface string
//   patches/0003-host-sin-discord.patch  hosted by the app (AutoSave by the page): no Discord button
//                                     in the title bar, no Discord link in File, no option for it
//
// Needs Rust (rustup) with the wasm32-unknown-unknown target, and wasm-bindgen-cli at the version
// in WordCraft's Cargo.lock (in PATH or in wordcraft/build/tools). Optional: wasm-opt (binaryen, in
// PATH or wordcraft/build/tools/binaryen/bin) to shrink the result. On Windows without Visual
// Studio, the x86_64-pc-windows-gnu toolchain links on its own. See wordcraft/README.md.
//
// Rebuilding is incremental: files are only rewritten when their content changes, and Cargo keeps
// its work in wordcraft/build/target.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const VERSION = process.env.WORDCRAFT_VERSION ?? "0.19.1";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const WORK = path.resolve(process.env.WORDCRAFT_WORK ?? path.join(HERE, "build"));
const SRC = path.join(WORK, `wordcraft-${VERSION}`);
const I18N = path.join(WORK, "craft-i18n");
const TARGET = path.join(WORK, "target");
const OUT = path.join(WORK, "dist");
const DEST = path.join(ROOT, "public", "wordcraft");
const EXE = process.platform === "win32" ? ".exe" : "";
const args = new Set(process.argv.slice(2));

function fail(msg) {
  console.error(`\n${msg}`);
  process.exit(1);
}

// ---------- downloads and zips ----------

async function cached(url, file) {
  if (fs.existsSync(file)) return fs.readFileSync(file);
  console.log(`Descargando ${url}`);
  const res = await fetch(url);
  if (!res.ok) fail(`No se pudo descargar ${url} (${res.status}).`);
  const bytes = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, bytes);
  fs.renameSync(`${file}.tmp`, file);
  return bytes;
}

/** The files of a GitHub source zip, without its top folder: Map<relative path, bytes>. */
function zipFiles(bytes) {
  const out = new Map();
  for (const [name, data] of Object.entries(unzipSync(new Uint8Array(bytes)))) {
    if (name.endsWith("/")) continue;
    const rel = name.slice(name.indexOf("/") + 1);
    if (!rel || rel.split("/").some((p) => p === ".." || p === "")) continue;
    out.set(rel, data);
  }
  return out;
}

/** Writes `files` under `dir`, touching only files whose content changed (Cargo rebuilds by date). */
function sync(dir, files) {
  let written = 0;
  for (const [rel, data] of files) {
    const file = path.join(dir, ...rel.split("/"));
    const buf = Buffer.from(data);
    if (fs.existsSync(file) && fs.readFileSync(file).equals(buf)) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    written++;
  }
  return written;
}

// ---------- unified diffs (what `git diff` writes) ----------

/** Parses a `git diff`: [{ path, isNew, hunks: [{ oldStart, lines: [" x", "-y", "+z"] }] }]. */
export function parsePatch(text) {
  const files = [];
  let cur = null;
  let hunk = null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("diff --git ")) {
      cur = { path: null, isNew: false, hunks: [] };
      files.push(cur);
      hunk = null;
    } else if (!cur) {
      continue;
    } else if (!hunk && line.startsWith("new file mode")) {
      cur.isNew = true;
    } else if (!hunk && line.startsWith("+++ ")) {
      cur.path = line.slice(4).replace(/^b\//, "").trim();
    } else if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line);
      if (!m) throw new Error(`Encabezado de hunk inválido: ${line}`);
      hunk = { oldStart: Number(m[1]), lines: [], noNewline: false };
      cur.hunks.push(hunk);
    } else if (hunk && (line.startsWith(" ") || line.startsWith("-") || line.startsWith("+"))) {
      hunk.lines.push(line);
    } else if (hunk && line.startsWith("\\")) {
      hunk.noNewline = true;
    } else if (hunk && line === "" && i < lines.length - 1) {
      hunk.lines.push(" "); // an empty context line some editors strip the space from
    }
  }
  return files.filter((f) => f.path);
}

/** Applies one file's hunks to `text`; a hunk is found at its line or nearby (the file moved). */
export function applyHunks(text, hunks, name) {
  const endsWithNewline = text === "" || text.endsWith("\n");
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  let offset = 0;
  for (const h of hunks) {
    const before = h.lines.filter((l) => !l.startsWith("+")).map((l) => l.slice(1));
    const after = h.lines.filter((l) => !l.startsWith("-")).map((l) => l.slice(1));
    const want = Math.max(0, h.oldStart - 1 + offset - (before.length === 0 ? -1 : 0));
    const matchesAt = (at) => at >= 0 && at + before.length <= lines.length && before.every((l, k) => lines[at + k] === l);
    let at = -1;
    for (let d = 0; d <= lines.length; d++) {
      if (matchesAt(want - d)) { at = want - d; break; }
      if (matchesAt(want + d)) { at = want + d; break; }
    }
    if (before.length === 0) at = Math.min(want, lines.length);
    if (at < 0) throw new Error(`${name}: el parche no encaja cerca de la línea ${h.oldStart}`);
    lines.splice(at, before.length, ...after);
    offset = at + after.length - (h.oldStart - 1 + before.length);
  }
  const noNewline = hunks.at(-1)?.noNewline && !endsWithNewline;
  return lines.join("\n") + (lines.length && !noNewline ? "\n" : "");
}

/** `files` (from a zip) with `patch` applied; new files are added. */
function patched(files, patchFile) {
  const out = new Map(files);
  for (const f of parsePatch(fs.readFileSync(patchFile, "utf8"))) {
    const base = f.isNew ? "" : out.has(f.path) ? Buffer.from(out.get(f.path)).toString("utf8") : null;
    if (base === null) fail(`${path.basename(patchFile)}: falta ${f.path} en el código de WordCraft ${VERSION}.`);
    try {
      out.set(f.path, Buffer.from(applyHunks(base, f.hunks, f.path), "utf8"));
    } catch (e) {
      fail(`${path.basename(patchFile)} no se puede aplicar a WordCraft ${VERSION}: ${e.message}\nHay que adaptar el parche a esta versión.`);
    }
  }
  return out;
}

// ---------- tools ----------

function which(name) {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const extra = [
    path.join(process.env.CARGO_HOME ?? path.join(os.homedir(), ".cargo"), "bin"),
    path.join(WORK, "tools"),
    path.join(WORK, "tools", "binaryen", "bin"),
  ];
  for (const dir of [...dirs, ...extra]) {
    const file = path.join(dir, name + EXE);
    if (fs.existsSync(file)) return file;
  }
  return null;
}

function run(cmd, argv, opts = {}) {
  console.log(`\n> ${path.basename(cmd)} ${argv.join(" ")}`);
  const r = spawnSync(cmd, argv, { stdio: "inherit", ...opts });
  if (r.error) fail(`No se pudo ejecutar ${cmd}: ${r.error.message}`);
  if (r.status !== 0) fail(`${path.basename(cmd)} terminó con error (código ${r.status}).`);
}

function capture(cmd, argv) {
  const r = spawnSync(cmd, argv, { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

// ---------- the build ----------

async function main() {
  fs.mkdirSync(WORK, { recursive: true });

  // 1. WordCraft's source at the tag, with the patch and the Spanish dictionaries.
  const zip = await cached(`https://codeload.github.com/storytold/wordcraft/zip/refs/tags/v${VERSION}`, path.join(WORK, `wordcraft-src-${VERSION}.zip`));
  let files = zipFiles(zip);
  if (!files.has("apps/wordcraft-web/Cargo.toml")) fail(`El zip de WordCraft ${VERSION} no tiene apps/wordcraft-web.`);
  files = patched(files, path.join(HERE, "patches", "0001-host-autosave.patch"));
  files = patched(files, path.join(HERE, "patches", "0003-host-sin-discord.patch"));
  const dict = path.join(HERE, "dictionaries", "es");
  for (const name of fs.readdirSync(dict)) files.set(`apps/wordcraft-web/dictionaries/es/${name}`, fs.readFileSync(path.join(dict, name)));
  console.log(`Código de WordCraft ${VERSION} con el parche: ${sync(SRC, files)} archivos actualizados en ${path.relative(ROOT, SRC)}`);

  // 2. The interface translations (craft-i18n at the commit WordCraft pins), with ours.
  const rev = Buffer.from(files.get("craft-i18n.rev") ?? "").toString("utf8").trim();
  if (!/^[0-9a-f]{40}$/.test(rev)) fail("No se encontró craft-i18n.rev en el código de WordCraft.");
  const i18nZip = await cached(`https://codeload.github.com/storytold/craft-i18n/zip/${rev}`, path.join(WORK, `craft-i18n-${rev.slice(0, 12)}.zip`));
  const i18n = patched(zipFiles(i18nZip), path.join(HERE, "patches", "0002-craft-i18n-es.patch"));
  console.log(`Traducciones (craft-i18n ${rev.slice(0, 12)}): ${sync(I18N, i18n)} archivos actualizados`);

  // 3. Tools.
  const cargo = which("cargo");
  if (!cargo) fail("Falta Rust: instalalo con rustup (https://rustup.rs) y agregá el objetivo con\n  rustup target add wasm32-unknown-unknown");
  const lock = Buffer.from(files.get("Cargo.lock")).toString("utf8");
  const wbVersion = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(lock)?.[1];
  const wasmBindgen = which("wasm-bindgen");
  const wbHave = wasmBindgen ? capture(wasmBindgen, ["--version"]).split(" ").pop() : "";
  if (!wasmBindgen || wbHave !== wbVersion)
    fail(`Falta wasm-bindgen ${wbVersion}${wbHave ? ` (hay ${wbHave})` : ""}: bajalo de https://github.com/wasm-bindgen/wasm-bindgen/releases/tag/${wbVersion}\no instalalo con: cargo install wasm-bindgen-cli --version ${wbVersion} --locked`);
  const wasmOpt = which("wasm-opt");

  // 4. Compile.
  const env = { ...process.env, CRAFT_I18N_DIR: I18N, CRAFT_I18N_REQUIRED: "1", CARGO_TARGET_DIR: TARGET };
  run(cargo, ["build", "--release", "--locked", "-p", "wordcraft-web", "--target", "wasm32-unknown-unknown"], { cwd: SRC, env });
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  run(wasmBindgen, ["--target", "web", "--weak-refs", "--no-typescript", "--out-dir", OUT, "--out-name", "wordcraft-web", path.join(TARGET, "wasm32-unknown-unknown", "release", "wordcraft-web.wasm")]);
  const bg = path.join(OUT, "wordcraft-web_bg.wasm");
  if (wasmOpt) {
    const features = ["bulk-memory", "nontrapping-float-to-int", "sign-ext", "mutable-globals", "reference-types", "multivalue"].map((f) => `--enable-${f}`);
    run(wasmOpt, ["-Oz", ...features, "-o", path.join(OUT, "opt.wasm"), bg]);
    fs.renameSync(path.join(OUT, "opt.wasm"), bg);
  } else {
    console.log("(sin wasm-opt: el resultado queda algo más grande)");
  }

  // 5. Content-hashed names, as Trunk does, so the files can be cached forever.
  const hash = crypto.createHash("sha256").update(fs.readFileSync(bg)).digest("hex").slice(0, 16);
  const js = `wordcraft-web-${hash}.js`;
  const wasm = `wordcraft-web-${hash}_bg.wasm`;
  fs.renameSync(bg, path.join(OUT, wasm));
  const glue = fs.readFileSync(path.join(OUT, "wordcraft-web.js"), "utf8").replaceAll("wordcraft-web_bg.wasm", wasm);
  fs.writeFileSync(path.join(OUT, js), glue);
  fs.rmSync(path.join(OUT, "wordcraft-web.js"));
  const page = fs.readFileSync(path.join(HERE, "index.template.html"), "utf8").replaceAll("__JS__", js).replaceAll("__WASM__", wasm);
  fs.writeFileSync(path.join(OUT, "index.html"), page);
  for (const name of ["LICENSE-MIT", "LICENSE-APACHE", "NOTICE", "ATTRIBUTION.md"]) fs.copyFileSync(path.join(SRC, name), path.join(OUT, name));
  fs.mkdirSync(path.join(OUT, "dictionaries-es"), { recursive: true });
  for (const name of ["LICENSE.md", "README.md"]) fs.copyFileSync(path.join(dict, name), path.join(OUT, "dictionaries-es", name));
  const build = {
    kind: "patched",
    version: VERSION,
    autosave: true,
    pageHost: true,
    viewOnly: true,
    spanishDictionaries: ["es-ES", "es-AR", "es-MX"],
    patch: "0001-host-autosave.patch",
    patches: ["0001-host-autosave.patch", "0003-host-sin-discord.patch"],
    noDiscord: true,
    wasmBindgen: wbVersion,
    wasmOpt: !!wasmOpt,
    rustc: capture(which("rustc") ?? "rustc", ["--version"]),
    built: new Date().toISOString().slice(0, 10),
  };
  fs.writeFileSync(path.join(OUT, "build.json"), JSON.stringify(build, null, 2) + "\n");
  const size = (fs.statSync(path.join(OUT, wasm)).size / 1024 / 1024).toFixed(1);
  console.log(`\nWordCraft ${VERSION} compilado (${size} MB) en ${path.relative(ROOT, OUT)}`);

  // 6. Install: the new build replaces the old one in one step.
  if (args.has("--sin-instalar")) return;
  const tmp = `${DEST}.nuevo`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(OUT, tmp, { recursive: true });
  fs.rmSync(DEST, { recursive: true, force: true });
  fs.renameSync(tmp, DEST);
  console.log(`Instalado en public/wordcraft. Reiniciá la app para servirlo (npm run detener, npm run iniciar).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
