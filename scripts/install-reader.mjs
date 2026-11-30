// Installs the official WordCraft web build used by the reading view (Favoritos) into
// public/wordcraft-lector. It is separate from the editor (public/wordcraft, patched): updating
// one never touches the other.
//
//   npm run wordcraft:lector                     the pinned version (downloads it from GitHub)
//   npm run wordcraft:lector -- 0.19.0 <sha256>  another version (its SHA-256 from the release)
//   npm run wordcraft:lector -- --zip <file.zip> a zip already downloaded (checked the same way)
//
// The reading view needs the page command API (`window.wordcraft`), present since 0.18. Works on
// Windows, macOS and Linux: Node only, no bash.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync } from "fflate";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEST = path.join(ROOT, "public", "wordcraft-lector");
const PINNED = { version: "0.19.1", sha256: "4124c4979e85619f00c12129b87164c841befeffafd752ab07cfe6ddc02a051a" };

const argv = process.argv.slice(2);
const zipArg = argv.includes("--zip") ? argv[argv.indexOf("--zip") + 1] : null;
const rest = argv.filter((a, i) => a !== "--zip" && argv[i - 1] !== "--zip");
const version = rest[0] ?? PINNED.version;
const expected = (rest[1] ?? (version === PINNED.version ? PINNED.sha256 : "")).toLowerCase();
if (!expected) {
  console.error(`Para la versión ${version} pasá también su SHA-256 (figura en la página de la versión en GitHub).`);
  process.exit(1);
}

let bytes;
if (zipArg) {
  bytes = fs.readFileSync(path.resolve(zipArg));
} else {
  const url = `https://github.com/storytold/wordcraft/releases/download/v${version}/wordcraft-web-${version}.zip`;
  console.log(`Descargando ${url}`);
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`No se pudo descargar (${res.status}).`);
    process.exit(1);
  }
  bytes = Buffer.from(await res.arrayBuffer());
}
const sha = crypto.createHash("sha256").update(bytes).digest("hex");
if (sha !== expected) {
  console.error(`El archivo no coincide con el publicado (SHA-256 ${sha}, se esperaba ${expected}). No se instaló nada.`);
  process.exit(1);
}

const prefix = `wordcraft-web-${version}/`;
const files = unzipSync(new Uint8Array(bytes));
const names = Object.keys(files).filter((n) => n.startsWith(prefix) && !n.endsWith("/"));
if (!names.some((n) => n === `${prefix}index.html`)) {
  console.error(`El zip no tiene ${prefix}index.html. No se instaló nada.`);
  process.exit(1);
}

const tmp = `${DEST}.nuevo`;
fs.rmSync(tmp, { recursive: true, force: true });
for (const name of names) {
  const rel = name.slice(prefix.length);
  if (rel.split("/").some((part) => part === ".." || part === "")) continue;
  const out = path.join(tmp, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, files[name]);
}
fs.writeFileSync(
  path.join(tmp, "build.json"),
  JSON.stringify({ kind: "official", role: "reader", version, sha256: sha, pageApi: true, installed: new Date().toISOString().slice(0, 10) }, null, 2) + "\n",
);
fs.rmSync(DEST, { recursive: true, force: true });
fs.renameSync(tmp, DEST);
console.log(`WordCraft ${version} (oficial) instalado como lector en public/wordcraft-lector (${names.length} archivos).`);
console.log("Reiniciá la app para servirlo (npm run detener, npm run iniciar).");
