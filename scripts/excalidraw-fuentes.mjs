// Copia las fuentes de Excalidraw (la pizarra, 0.4.9) a public/excalidraw/fonts, para que la app
// las sirva ella misma: sin esto Excalidraw las baja de internet (y la política de seguridad de la
// página lo frena). Se corre solo antes de compilar (npm run build, dev y scripts/escritorio.mjs).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const desde = path.join(ROOT, "node_modules", "@excalidraw", "excalidraw", "dist", "prod", "fonts");
const hacia = path.join(ROOT, "public", "excalidraw", "fonts");

if (!fs.existsSync(desde)) {
  console.error(`No están las fuentes de Excalidraw en ${desde}. Corré npm install.`);
  process.exit(1);
}
fs.rmSync(hacia, { recursive: true, force: true });
fs.mkdirSync(path.dirname(hacia), { recursive: true });
fs.cpSync(desde, hacia, { recursive: true });
let n = 0;
for (const e of fs.readdirSync(hacia, { recursive: true, withFileTypes: true })) if (e.isFile()) n++;
console.log(`Fuentes de la pizarra: ${n} archivos en public/excalidraw/fonts`);
