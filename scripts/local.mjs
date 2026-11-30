// npm run dev:local: the development server (hot reload) in local mode (no Google; files kept in
// data/local-drive), without needing a .env.local file. For everyday use, `npm run local` instead.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const nextBin = require.resolve("next/dist/bin/next");
const env = { ...process.env, STORAGE_MODE: "local" };

console.log("Modo local (sin Google): abrí http://localhost:3000 cuando diga «Ready».");
const child = spawn(process.execPath, [nextBin, "dev", ...process.argv.slice(2)], { stdio: "inherit", env });
child.on("exit", (code) => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
