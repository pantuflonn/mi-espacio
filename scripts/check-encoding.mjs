// Lists source files whose text is not clean UTF-8 (replacement characters or doubly-encoded accents).
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ["src", "tests", "scripts"];
const bad = [];
function walk(p) {
  const st = statSync(p);
  if (st.isDirectory()) {
    for (const e of readdirSync(p)) if (e !== "node_modules" && !e.startsWith(".next")) walk(path.join(p, e));
    return;
  }
  if (!/\.(ts|tsx|mjs|js|css|md|json)$/.test(p)) return;
  const text = readFileSync(p, "utf8");
  if (text.includes("\uFFFD") || /Ã[\u0080-\u00BF]|Â[«»¡¿]/.test(text)) bad.push(p);
}
for (const r of roots) walk(r);
console.log(bad.length ? `Con problemas de codificación:\n${bad.join("\n")}` : "Codificación OK");
