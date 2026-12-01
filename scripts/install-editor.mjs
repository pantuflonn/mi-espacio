// Installs the editor (WordCraft with this app's patches: autosave, live theme, read-only documents,
// Spanish spelling, no Discord button) into public/wordcraft, from the build published in this repository's Releases.
// Building it yourself needs Rust and about half an hour (npm run wordcraft:build); this takes a minute.
//
//   npm run wordcraft:editor                          uses wordcraft-editor-<version>.zip if it is in this
//                                                     folder or in Downloads; otherwise downloads it
//   node scripts/install-editor.mjs --zip <file.zip>  a zip somewhere else
//
// Without a connection, download the zip from the Releases page in the browser (it lands in Downloads)
// and run the command. If the repository is ever private again, GITHUB_TOKEN (or GH_TOKEN) set to a
// token that can read it lets the script download it.
// The zip is checked against its SHA-256 before anything is installed. Node only: works on Windows,
// macOS and Linux.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEST = path.join(ROOT, "public", "wordcraft");
const REPO = "pantuflonn/mi-espacio";
// 0.19.1-2 (1-dic): WordCraft 0.19.1 with patches 0001 and 0003 (no Discord button inside the app).
const PINNED = {
  version: "0.19.1-2",
  tag: "editor-0.19.1-2",
  sha256: "94797d5f585671d38ef9bcc6c7d27edb957b271d4ab78c6986936782e56bd0f7",
};
const FILE = `wordcraft-editor-${PINNED.version}.zip`;
const PAGE = `https://github.com/${REPO}/releases/tag/${PINNED.tag}`;

function fail(msg) {
  console.error(`\n${msg}`);
  process.exit(1);
}

/** The zip given with --zip, or one already downloaded to this folder or to Downloads. */
function localZip() {
  const argv = process.argv.slice(2);
  const i = argv.indexOf("--zip");
  if (i >= 0) {
    const file = argv[i + 1] ? path.resolve(argv[i + 1]) : "";
    if (!file || !fs.existsSync(file)) fail(`No encuentro el archivo ${argv[i + 1] ?? "(falta la ruta después de --zip)"}.`);
    return file;
  }
  const home = os.homedir();
  const places = [ROOT, path.join(home, "Downloads"), path.join(home, "Descargas"), home];
  return places.map((dir) => path.join(dir, FILE)).find((f) => fs.existsSync(f)) ?? null;
}

async function download() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    const headers = { Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "mi-espacio" };
    const rel = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${PINNED.tag}`, { headers: { ...headers, Accept: "application/vnd.github+json" } });
    if (!rel.ok) fail(`GitHub no dio la versión ${PINNED.tag} (${rel.status}). ¿El token puede leer ${REPO}?`);
    const asset = ((await rel.json()).assets ?? []).find((a) => a.name === FILE);
    if (!asset) fail(`La versión ${PINNED.tag} no tiene ${FILE}.`);
    console.log(`Descargando ${FILE} (${(asset.size / 1024 / 1024).toFixed(1)} MB) con el token…`);
    const res = await fetch(asset.url, { headers: { ...headers, Accept: "application/octet-stream" } });
    if (!res.ok) fail(`No se pudo descargar (${res.status}).`);
    return Buffer.from(await res.arrayBuffer());
  }
  const url = `https://github.com/${REPO}/releases/download/${PINNED.tag}/${FILE}`;
  console.log(`Descargando ${url}`);
  const res = await fetch(url).catch(() => null);
  if (!res?.ok) {
    fail(
      `No se pudo descargar el editor${res ? ` (${res.status})` : ""}. Revisá la conexión, o bajalo a mano:\n` +
        `  1. Entrá a ${PAGE}\n` +
        `  2. Descargá ${FILE} (queda en Descargas)\n` +
        `  3. Volvé a correr: npm run wordcraft:editor`,
    );
  }
  return Buffer.from(await res.arrayBuffer());
}

const zipFile = localZip();
if (zipFile) console.log(`Usando ${zipFile}`);
const bytes = zipFile ? fs.readFileSync(zipFile) : await download();

const sha = crypto.createHash("sha256").update(bytes).digest("hex");
if (sha !== PINNED.sha256) {
  fail(`El archivo no coincide con el publicado (SHA-256 ${sha}, se esperaba ${PINNED.sha256}). No se instaló nada.\nVolvé a descargarlo desde ${PAGE}.`);
}

const prefix = `wordcraft-editor-${PINNED.version}/`;
const files = unzipSync(new Uint8Array(bytes));
const names = Object.keys(files).filter((n) => n.startsWith(prefix) && !n.endsWith("/"));
const index = files[`${prefix}index.html`];
if (!index) fail(`El zip no tiene ${prefix}index.html. No se instaló nada.`);
const wasm = /wordcraft-web-[0-9a-f]+_bg\.wasm/.exec(Buffer.from(index).toString("utf8"))?.[0];
if (!wasm || !files[`${prefix}${wasm}`]) fail("El zip no tiene el editor que nombra su index.html. No se instaló nada.");

// Into a new folder first, then one swap: a failure never leaves half an editor.
const tmp = `${DEST}.nuevo`;
fs.rmSync(tmp, { recursive: true, force: true });
for (const name of names) {
  const rel = name.slice(prefix.length);
  if (rel.split("/").some((part) => part === ".." || part === "")) continue;
  const out = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, files[name]);
}
fs.rmSync(DEST, { recursive: true, force: true });
fs.renameSync(tmp, DEST);
console.log(`Editor WordCraft ${PINNED.version} (con el parche de la app) instalado en public/wordcraft (${names.length} archivos).`);
console.log("Si la app ya estaba funcionando, reiniciala para servirlo (npm run detener, npm run iniciar).");
