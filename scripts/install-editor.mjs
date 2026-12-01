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
// The zip is checked against its SHA-256 before anything is installed. If a Release has the
// editor's files loose instead of the zip (0.19.1-2 was uploaded that way), each file is
// downloaded and checked against its own SHA-256. Node only: works on Windows, macOS and Linux.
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
  /** The same files as the zip, loose in the Release: [asset name, path in the editor, SHA-256]. */
  files: [
    ["ATTRIBUTION.md", "ATTRIBUTION.md", "3fc09b7189d078901db77a477bc2dc2007d9a139d59057c67cd5d46e8491d435"],
    ["build.json", "build.json", "5eff7c973c81b6bf320a61f0a6ed4f2c09550cb44e8140adb6e58f3964efac0f"],
    ["index.html", "index.html", "42e38d817f276a4988848091e86796ec69ec39617f1d7f802889b8236a52d6dd"],
    ["inline0.js", "snippets/eframe-d31a8450ea12dfc1/inline0.js", "22a98f9d0c5a0532d291bdc9a3050439420b3d11143b4568fcfd3c66fff36995"],
    ["LICENSE-APACHE", "LICENSE-APACHE", "0d542e0c8804e39aa7f37eb00da5a762149dc682d7829451287e11b938e94594"],
    ["LICENSE-MIT", "LICENSE-MIT", "fc257de83c44ae49e4aad1cf777b886794be3ac9c8d00c010ef55935d5bbeba5"],
    ["LICENSE.md", "dictionaries-es/LICENSE.md", "2b70fd5cb8d3b34cc6ae322c969557a2270b99017594addb2531ef5ffd9e1b17"],
    ["NOTICE", "NOTICE", "8ff59a56c883fd708ed041c7a0ce4e16bb040e03027d94677d324ce711ebba2d"],
    ["README.md", "dictionaries-es/README.md", "07e54a32febb278d7ec6698ba67688b0ab1ab1967e0cf1efc0fac2056f57369f"],
    ["wordcraft-web-2ea58f138e30933f.js", "wordcraft-web-2ea58f138e30933f.js", "23d5f19584df30da1583d581fb3b27421d0fab8ce68a24f76dd9f9ba2cdb189f"],
    ["wordcraft-web-2ea58f138e30933f_bg.wasm", "wordcraft-web-2ea58f138e30933f_bg.wasm", "2ea58f138e30933fb638fb4f28c1e5ff554e91b30a6024bd47ab34aec5e84a8c"],
  ],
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

/** One of the editor's files loose in the Release, checked against its SHA-256. */
function checked(bytes, [asset, , sha256]) {
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  if (sha !== sha256) fail(`${asset} no coincide con el publicado (SHA-256 ${sha}, se esperaba ${sha256}). No se instaló nada.`);
  return bytes;
}

async function download() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    const headers = { Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "mi-espacio" };
    const rel = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${PINNED.tag}`, { headers: { ...headers, Accept: "application/vnd.github+json" } });
    if (!rel.ok) fail(`GitHub no dio la versión ${PINNED.tag} (${rel.status}). ¿El token puede leer ${REPO}?`);
    const assets = (await rel.json()).assets ?? [];
    const get = async (asset) => {
      console.log(`Descargando ${asset.name} (${(asset.size / 1024 / 1024).toFixed(1)} MB) con el token…`);
      const res = await fetch(asset.url, { headers: { ...headers, Accept: "application/octet-stream" } });
      if (!res.ok) fail(`No se pudo descargar ${asset.name} (${res.status}).`);
      return Buffer.from(await res.arrayBuffer());
    };
    const zip = assets.find((a) => a.name === FILE);
    if (zip) return { zip: await get(zip) };
    const byName = new Map(assets.map((a) => [a.name, a]));
    if (!PINNED.files.every(([name]) => byName.has(name))) fail(`La versión ${PINNED.tag} no tiene ${FILE} ni los archivos del editor.`);
    const loose = new Map();
    for (const entry of PINNED.files) loose.set(entry[1], checked(await get(byName.get(entry[0])), entry));
    return { loose };
  }
  const base = `https://github.com/${REPO}/releases/download/${PINNED.tag}`;
  console.log(`Descargando ${base}/${FILE}`);
  const res = await fetch(`${base}/${FILE}`).catch(() => null);
  if (res?.ok) return { zip: Buffer.from(await res.arrayBuffer()) };
  if (res?.status === 404) {
    // The Release has the editor's files loose instead of the zip.
    const loose = new Map();
    for (const entry of PINNED.files) {
      console.log(`Descargando ${base}/${entry[0]}`);
      const r = await fetch(`${base}/${entry[0]}`).catch(() => null);
      if (!r?.ok) fail(`No se pudo descargar ${entry[0]}${r ? ` (${r.status})` : ""}. Revisá la conexión y volvé a intentar.`);
      loose.set(entry[1], checked(Buffer.from(await r.arrayBuffer()), entry));
    }
    return { loose };
  }
  fail(
    `No se pudo descargar el editor${res ? ` (${res.status})` : ""}. Revisá la conexión, o bajalo a mano:\n` +
      `  1. Entrá a ${PAGE}\n` +
      `  2. Descargá ${FILE} (queda en Descargas)\n` +
      `  3. Volvé a correr: npm run wordcraft:editor`,
  );
}

const zipFile = localZip();
if (zipFile) console.log(`Usando ${zipFile}`);
const got = zipFile ? { zip: fs.readFileSync(zipFile) } : await download();

/** The editor's files: path inside the editor → contents. */
let files;
if (got.zip) {
  const sha = crypto.createHash("sha256").update(got.zip).digest("hex");
  if (sha !== PINNED.sha256) {
    fail(`El archivo no coincide con el publicado (SHA-256 ${sha}, se esperaba ${PINNED.sha256}). No se instaló nada.\nVolvé a descargarlo desde ${PAGE}.`);
  }
  const prefix = `wordcraft-editor-${PINNED.version}/`;
  const unzipped = unzipSync(new Uint8Array(got.zip));
  files = new Map(
    Object.keys(unzipped)
      .filter((n) => n.startsWith(prefix) && !n.endsWith("/"))
      .map((n) => [n.slice(prefix.length), unzipped[n]]),
  );
} else {
  files = got.loose;
}
const index = files.get("index.html");
if (!index) fail("Falta el index.html del editor. No se instaló nada.");
const wasm = /wordcraft-web-[0-9a-f]+_bg\.wasm/.exec(Buffer.from(index).toString("utf8"))?.[0];
if (!wasm || !files.get(wasm)) fail("Falta el editor que nombra su index.html. No se instaló nada.");

// Into a new folder first, then one swap: a failure never leaves half an editor.
const tmp = `${DEST}.nuevo`;
fs.rmSync(tmp, { recursive: true, force: true });
for (const [rel, contents] of files) {
  if (rel.split("/").some((part) => part === ".." || part === "")) continue;
  const out = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, contents);
}
fs.rmSync(DEST, { recursive: true, force: true });
fs.renameSync(tmp, DEST);
console.log(`Editor WordCraft ${PINNED.version} (con el parche de la app) instalado en public/wordcraft (${files.size} archivos).`);
console.log("Si la app ya estaba funcionando, reiniciala para servirlo (npm run detener, npm run iniciar).");
