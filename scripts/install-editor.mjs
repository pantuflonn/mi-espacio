// Installs the editor (WordCraft with this app's patch: autosave, live theme, read-only documents,
// Spanish spelling) into public/wordcraft, from the build published in this repository's Releases.
// Building it yourself needs Rust and about half an hour (npm run wordcraft:build); this takes a minute.
//
//   npm run wordcraft:editor                          finds wordcraft-editor-<version>.zip in this folder
//                                                     or in Downloads; if it isn't there, downloads it
//   node scripts/install-editor.mjs --zip <file.zip>  a zip somewhere else
//
// While the repository is private, GitHub only lets signed-in people download the zip: download it
// from the Releases page in the browser (it lands in Downloads) and run the command. With GITHUB_TOKEN
// (or GH_TOKEN) set to a token that can read the repository, the script downloads it itself.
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
const PINNED = {
  version: "0.19.1",
  tag: "editor-0.19.1",
  sha256: "ceffe96620992ef51a2cb0a402b38d79f2d7bc5bcf830c19c38d2d77fb28e4c8",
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
      `No se pudo descargar el editor${res ? ` (${res.status})` : ""}. Si el repositorio es privado, GitHub solo deja bajarlo con tu cuenta:\n` +
        `  1. Entrá a ${PAGE} (con tu sesión de GitHub iniciada)\n` +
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
console.log(`Editor WordCraft ${PINNED.version} (con el parche de Mi espacio) instalado en public/wordcraft (${names.length} archivos).`);
console.log("Si la app ya estaba funcionando, reiniciala para servirlo (npm run detener, npm run iniciar).");
