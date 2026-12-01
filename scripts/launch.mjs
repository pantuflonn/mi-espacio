// Starts, opens, stops and installs the app for everyday use.
//
//   npm run iniciar              start in the background (if it isn't running) and open the browser
//   npm run local                the same, forcing local mode (no Google)
//   npm run detener              stop it
//   npm run estado               is it running?
//   npm run instalar-accesos     Windows: the app's icon on the desktop + start with Windows
//   npm run quitar-accesos       remove both
//
// On Windows the app opens in its own window of the default browser (Brave, Chrome or Edge), without
// tabs or address bar; `--pestana` opens it in a normal tab instead.
//
// The server keeps running after you close the terminal or the browser, restarts by itself if it
// fails (scripts/server.mjs) and only accepts connections from this computer.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.PORT ?? 3000);
const URL_APP = `http://localhost:${PORT}`;
const PID_FILE = path.join(ROOT, "data", "server.pid");
const LOG_FILE = path.join(ROOT, "data", "logs", "server.log");
const args = new Set(process.argv.slice(2));
const isWin = process.platform === "win32";

/** The app's visible name, from the one place it is written (src/shared/brand.json). */
function appName() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, "src", "shared", "brand.json"), "utf8")).name || "Miiseik";
  } catch {
    return "Miiseik";
  }
}
const APP_NAME = appName();

async function health() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(5000) });
    const body = await res.json();
    return body?.app === "mi-espacio" ? body : null;
  } catch {
    return null;
  }
}

function portInUse() {
  return new Promise((resolve) => {
    const s = net.connect({ host: "127.0.0.1", port: PORT });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });
}

function supervisorPid() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, "utf8"));
    if (!pid) return null;
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

/**
 * The browser to open the app in its own window (no tabs, no address bar, like an installed
 * program): the default browser when it is Brave, Chrome or Edge, which open `--app=` windows.
 * Their saved data (the editor's preferences, changes not yet uploaded) stays the same as in a
 * normal tab of that browser. Other browsers (Firefox…), or `--pestana`, open a normal tab.
 */
function appWindowBrowser() {
  if (!isWin || args.has("--pestana")) return null;
  let progId = "";
  try {
    const out = execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\http\\UserChoice", "/v", "ProgId"], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    progId = /ProgId\s+REG_SZ\s+(\S+)/i.exec(out)?.[1] ?? "";
  } catch {
    return null;
  }
  const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].filter(Boolean);
  const find = (rel) => roots.map((r) => path.join(r, rel)).find((p) => fs.existsSync(p)) ?? null;
  if (/^BraveHTML/i.test(progId)) return find("BraveSoftware\\Brave-Browser\\Application\\brave.exe");
  if (/^ChromeHTML/i.test(progId)) return find("Google\\Chrome\\Application\\chrome.exe");
  if (/^MSEdgeHTM/i.test(progId)) return find("Microsoft\\Edge\\Application\\msedge.exe");
  return null;
}

function openBrowser() {
  const appBrowser = appWindowBrowser();
  const [cmd, cmdArgs] = appBrowser
    ? [appBrowser, [`--app=${URL_APP}`, "--start-maximized"]]
    : isWin
      ? ["cmd", ["/c", "start", "", URL_APP]]
      : [process.platform === "darwin" ? "open" : "xdg-open", [URL_APP]];
  const child = spawn(cmd, cmdArgs, { detached: true, stdio: "ignore", windowsHide: !appBrowser });
  child.on("error", () => console.log(`Abrí ${URL_APP} en el navegador.`));
  child.unref();
}

function startSupervisor() {
  const child = spawn(process.execPath, [path.join(ROOT, "scripts", "server.mjs"), ...(args.has("--local") ? ["--local"] : [])], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

function tailLog(lines = 25) {
  try {
    return fs.readFileSync(LOG_FILE, "utf8").trimEnd().split("\n").slice(-lines).join("\n");
  } catch {
    return "(sin registro todavía)";
  }
}

async function start({ open }) {
  if (await health()) {
    console.log(`${APP_NAME} ya está funcionando en ${URL_APP}`);
    if (open) openBrowser();
    return;
  }
  if (!supervisorPid()) {
    if (await portInUse()) {
      console.error(
        `El puerto ${PORT} está ocupado por otro programa (¿quedó abierta una terminal con "npm run dev"?).\n` +
          `Cerralo (Ctrl+C en esa terminal) y volvé a intentar.`,
      );
      process.exit(1);
    }
    startSupervisor();
    console.log(`Iniciando ${APP_NAME} en segundo plano…`);
    if (!open) return; // al entrar a Windows: no hace falta esperar
  } else {
    console.log(`${APP_NAME} se está iniciando…`);
  }
  console.log("(La primera vez, o después de cambiar el código, se compila: puede tardar un par de minutos.)");
  const deadline = Date.now() + 15 * 60_000;
  let dots = 0;
  while (Date.now() < deadline) {
    if (await health()) {
      console.log(`\nListo: ${URL_APP}`);
      if (open) openBrowser();
      return;
    }
    if (!supervisorPid()) break;
    process.stdout.write(++dots % 10 === 0 ? ".\n" : ".");
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.error(`\nNo arrancó. Últimas líneas del registro (${LOG_FILE}):\n${tailLog()}`);
  process.exit(1);
}

function stop() {
  const pid = supervisorPid();
  if (!pid) {
    console.log(`${APP_NAME} no estaba funcionando.`);
    return;
  }
  try {
    if (isWin) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    else process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid);
    } catch {}
  }
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch {}
  console.log(`${APP_NAME} se detuvo.`);
}

async function status() {
  const h = await health();
  if (h) console.log(`Funcionando en ${URL_APP} (modo ${h.storageMode === "local" ? "local" : "Google Drive"}).`);
  else if (supervisorPid()) console.log("Iniciando o reiniciándose. Registro:\n" + tailLog(10));
  else console.log("Detenido. Iniciá con: npm run iniciar");
}

function powershell(script) {
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", script], { stdio: "inherit" });
}

/** A value inside a PowerShell '…' string. */
const ps = (s) => String(s).replace(/'/g, "''");

/**
 * PowerShell that deletes this app's shortcuts from the desktop and from «Inicio de Windows»,
 * whatever their name: the ones that run this same scripts/launch.mjs. So renaming the app (or
 * reinstalling) never leaves an old icon behind.
 */
function removeOursPs() {
  const script = ps(path.join(ROOT, "scripts", "launch.mjs"));
  return `
    $ws = New-Object -ComObject WScript.Shell
    foreach ($dir in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Startup'))) {
      Get-ChildItem -LiteralPath $dir -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
        $l = $ws.CreateShortcut($_.FullName)
        if ($l.Arguments -and $l.Arguments.Contains('${script}')) { Remove-Item -LiteralPath $_.FullName -ErrorAction SilentlyContinue }
      }
    }
  `;
}

function installShortcuts() {
  if (!isWin) {
    console.log("Los accesos directos automáticos son para Windows. En otros sistemas usá: npm run iniciar");
    return;
  }
  const node = ps(process.execPath);
  const script = ps(path.join(ROOT, "scripts", "launch.mjs"));
  const root = ps(ROOT);
  const name = ps(APP_NAME);
  const ico = path.join(ROOT, "public", "icons", "app.ico");
  const icon = fs.existsSync(ico) ? `'${ps(ico)},0'` : `"$env:SystemRoot\\System32\\shell32.dll,1"`;
  const mode = args.has("--local") ? " --local" : "";
  powershell(`
    ${removeOursPs()}
    $desk = [Environment]::GetFolderPath('Desktop')
    $startup = [Environment]::GetFolderPath('Startup')
    $s = $ws.CreateShortcut((Join-Path $desk '${name}.lnk'))
    $s.TargetPath = '${node}'
    $s.Arguments = '"${script}"${mode}'
    $s.WorkingDirectory = '${root}'
    $s.WindowStyle = 7
    $s.IconLocation = ${icon}
    $s.Description = 'Abre ${name} (y lo inicia si hace falta)'
    $s.Save()
    $b = $ws.CreateShortcut((Join-Path $startup '${name} (servidor).lnk'))
    $b.TargetPath = '${node}'
    $b.Arguments = '"${script}" --background${mode}'
    $b.WorkingDirectory = '${root}'
    $b.WindowStyle = 7
    $b.IconLocation = ${icon}
    $b.Description = 'Inicia el servidor de ${name} al entrar a Windows'
    $b.Save()
    Write-Host 'Listo: icono ''${name}'' en el escritorio, y el servidor arranca solo al entrar a Windows.'
  `);
}

function removeShortcuts() {
  if (!isWin) return;
  powershell(`
    ${removeOursPs()}
    Write-Host 'Accesos directos quitados.'
  `);
}

if (args.has("--stop")) stop();
else if (args.has("--status")) await status();
else if (args.has("--install-shortcuts")) installShortcuts();
else if (args.has("--remove-shortcuts")) removeShortcuts();
else await start({ open: !args.has("--background") });
