// Arma la app de escritorio (Electron) para Windows.
//
//   npm run escritorio              arma el servidor y abre la app con datos de prueba (un perfil temporal)
//   npm run escritorio:instalador   arma el servidor y el instalador (queda en dist-escritorio/)
//   npm run escritorio:publicar     lo mismo y lo publica como Release de GitHub (lo usa GitHub Actions)
//
// El servidor es el mismo Next.js de siempre en modo "standalone" (solo los archivos que usa), en
// .next-escritorio/ para no tocar el .next de la app que ya está funcionando. Antes de empaquetar se
// comprueba que no vaya nada privado: ni .env.local, ni data/, ni claves.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = ".next-escritorio";
const STANDALONE = path.join(ROOT, DIST, "standalone");
const ESCRITORIO = path.join(ROOT, "escritorio");
const args = new Set(process.argv.slice(2));
const brand = JSON.parse(fs.readFileSync(path.join(ROOT, "src", "shared", "brand.json"), "utf8"));
const appPkg = JSON.parse(fs.readFileSync(path.join(ESCRITORIO, "package.json"), "utf8"));
/** La versión: la de la etiqueta en GitHub Actions (v1.2.3), si no la de escritorio/package.json. */
const version = (process.env.MI_ESPACIO_VERSION || appPkg.version).replace(/^v/, "");

function paso(texto) {
  console.log(`\n== ${texto}`);
}

function correr(archivo, argumentos, env = {}) {
  const r = spawnSync(process.execPath, [archivo, ...argumentos], { cwd: ROOT, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) {
    console.error(`\nFalló: ${path.relative(ROOT, archivo)} ${argumentos.join(" ")}`);
    process.exit(r.status ?? 1);
  }
}

function exigir(condicion, mensaje) {
  if (!condicion) {
    console.error(`\n${mensaje}`);
    process.exit(1);
  }
}

// 1. El editor y el lector tienen que estar instalados (van dentro de la app).
exigir(
  fs.existsSync(path.join(ROOT, "public", "wordcraft", "index.html")) && fs.existsSync(path.join(ROOT, "public", "wordcraft-lector", "index.html")),
  "Falta el editor o el lector de WordCraft en public/. Corré primero: npm run preparar",
);

// 2. El servidor.
if (!args.has("--sin-compilar")) {
  paso("Compilando el servidor (Next.js standalone)");
  fs.rmSync(path.join(ROOT, DIST), { recursive: true, force: true });
  correr(path.join(ROOT, "scripts", "build-sw.mjs"), []);
  correr(path.join(ROOT, "scripts", "excalidraw-fuentes.mjs"), []);
  correr(path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), ["build"], {
    MI_ESPACIO_STANDALONE: "1",
    NEXT_DIST_DIR: DIST,
    NEXT_TELEMETRY_DISABLED: "1",
  });
  exigir(fs.existsSync(path.join(STANDALONE, "server.js")), `No se generó ${DIST}/standalone/server.js.`);
  // standalone no copia los archivos estáticos: van al lado del servidor.
  fs.cpSync(path.join(ROOT, "public"), path.join(STANDALONE, "public"), { recursive: true });
  fs.cpSync(path.join(ROOT, DIST, "static"), path.join(STANDALONE, DIST, "static"), { recursive: true });
}

// 3. Nada privado dentro de lo que se empaqueta.
paso("Revisando que no vaya nada privado");
const prohibidos = [/^\.env(?!\.example$)/i, /^secret\.key$/i, /^app\.db/i, /^server\.pid$/i];
// data y respaldo entran por el rastreo de archivos de Next (lee process.cwd()); escritorio y wordcraft
// (fuentes del editor) no los usa el servidor.
const carpetasProhibidas = new Set(["data", "respaldo", "Claude outputs", "sitio", "dist-escritorio", ".git", "escritorio", "wordcraft"]);
function limpiar(dir, rel = "") {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const ruta = path.join(dir, e.name);
    const relativa = path.join(rel, e.name);
    if (e.isDirectory()) {
      if (!rel && carpetasProhibidas.has(e.name)) {
        fs.rmSync(ruta, { recursive: true, force: true });
        console.log(`  quitado: ${relativa}${path.sep}`);
      } else if (e.name !== "node_modules" || rel === "") {
        limpiar(ruta, relativa);
      }
    } else if (prohibidos.some((p) => p.test(e.name))) {
      fs.rmSync(ruta, { force: true });
      console.log(`  quitado: ${relativa}`);
    }
  }
}
limpiar(STANDALONE);

// 4. Nombre e ícono de la ventana, desde el mismo lugar que la app.
fs.writeFileSync(path.join(ESCRITORIO, "marca.json"), JSON.stringify(brand, null, 2) + "\n");
fs.copyFileSync(path.join(ROOT, "public", "icons", "app.ico"), path.join(ESCRITORIO, "icono.ico"));

// 5a. Probar: abre la app con un perfil temporal (no toca tus datos ni tus ajustes).
if (args.has("--abrir")) {
  const electron = path.join(ROOT, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
  if (!fs.existsSync(electron)) correr(path.join(ROOT, "node_modules", "electron", "install.js"), []);
  const perfil = args.has("--perfil-real") ? undefined : process.env.MI_ESPACIO_PERFIL || path.join(os.tmpdir(), "miiseik-prueba");
  paso(`Abriendo ${brand.name}${perfil ? ` con el perfil de prueba ${perfil}` : ""}`);
  const r = spawnSync(electron, [ESCRITORIO], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...(perfil ? { MI_ESPACIO_PERFIL: perfil } : {}), MI_ESPACIO_DEPURAR: "1" },
  });
  process.exit(r.status ?? 0);
}

// 5b. El instalador (y, en GitHub Actions, el Release).
if (args.has("--instalador")) {
  // Las dependencias de la ventana (solo electron-updater) van aparte de las de la app web: sin
  // esto, electron-builder metería en el instalador todo node_modules (Next, React…) por duplicado.
  if (!fs.existsSync(path.join(ESCRITORIO, "node_modules", "electron-updater", "package.json"))) {
    paso("Instalando las dependencias de la ventana (escritorio/)");
    const r = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: ESCRITORIO, stdio: "inherit", shell: process.platform === "win32" });
    exigir(r.status === 0, "No se pudieron instalar las dependencias de escritorio/.");
  }
  const electronPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "node_modules", "electron", "package.json"), "utf8"));
  paso(`Armando el instalador de ${brand.name} ${version} (Electron ${electronPkg.version})`);
  const { build, Platform, Arch } = await import("electron-builder");
  const publicar = args.has("--publicar");
  await build({
    targets: Platform.WINDOWS.createTarget("nsis", Arch.x64),
    publish: publicar ? "always" : "never",
    config: {
      appId: "com.pantuflonn.miiseik",
      productName: brand.name,
      executableName: brand.name,
      copyright: "© 2026 pantuflonn",
      electronVersion: electronPkg.version,
      extraMetadata: { version, productName: brand.name, description: brand.description },
      directories: { app: "escritorio", output: "dist-escritorio" },
      files: ["**/*"],
      extraResources: [{ from: path.join(DIST, "standalone"), to: "servidor", filter: ["**/*"] }],
      // electron-builder no copia carpetas node_modules dentro de extraResources: las del servidor
      // (Next, React) se agregan acá, después de armar la carpeta de la app y antes del instalador.
      afterPack: async (contexto) => {
        const destino = path.join(contexto.appOutDir, "resources", "servidor", "node_modules");
        fs.cpSync(path.join(STANDALONE, "node_modules"), destino, { recursive: true });
        exigir(fs.existsSync(path.join(destino, "next", "package.json")), "No se copiaron los módulos del servidor.");
      },
      asar: true,
      win: { icon: "public/icons/app.ico", artifactName: "${productName}-Setup-${version}.${ext}" },
      nsis: {
        oneClick: true,
        perMachine: false,
        deleteAppDataOnUninstall: false,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: brand.name,
        uninstallDisplayName: brand.name,
      },
      // En GitHub Actions el Release ya existe como borrador (ver .github/workflows/escritorio.yml):
      // electron-builder sube ahí el instalador y latest.yml, y el workflow lo publica.
      publish: [{ provider: "github", owner: "pantuflonn", repo: "mi-espacio", releaseType: "draft" }],
    },
  });
  console.log(`\nListo: dist-escritorio/${brand.name}-Setup-${version}.exe`);
}
