// Miiseik para Windows: una ventana propia alrededor del servidor de la app (el mismo Next.js de
// siempre, en modo "standalone"), que corre en esta PC. Lo arma scripts/escritorio.mjs.
//
// - Datos: %APPDATA%\Miiseik\datos (base, documentos, registros). Ajustes: %APPDATA%\Miiseik\ajustes.env
//   (lo que antes iba en .env.local). Esa carpeta no cambia aunque cambie el nombre visible.
// - El servidor escucha solo en 127.0.0.1, en un puerto fijo que se elige la primera vez y queda
//   guardado en ajustes.env (APP_URL): la dirección de la app no cambia entre una vez y otra.
// - Conectar Google, Discord o Steam se abre en el navegador de la persona (Google no deja iniciar
//   sesión dentro de apps); al volver, Conexiones se actualiza sola.
// - Se actualiza sola desde los Releases de GitHub (electron-updater, ver actualizar.js); Ajustes ›
//   Acerca de muestra la versión y tiene «Actualizar ahora» (por preload.js).
"use strict";

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeTheme, session, shell, utilityProcess } = require("electron");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const { crearActualizador } = require("./actualizar");

/** %APPDATA%\Miiseik: fija, así un cambio del nombre visible no mueve los datos de nadie. */
const CARPETA = "Miiseik";
const ID_APP = "com.pantuflonn.miiseik";
const PUERTO_INICIAL = 47100;
const HOST = "127.0.0.1";
/** Lo que la página puede pedir sin preguntar; todo lo demás (cámara, micrófono, ubicación…) se niega. */
const PERMISOS = new Set(["clipboard-read", "clipboard-sanitized-write", "fullscreen", "local-fonts"]);

const marca =
  leerJson(path.join(__dirname, "marca.json")) || leerJson(path.join(__dirname, "..", "src", "shared", "brand.json")) || {};
const NOMBRE = marca.name || "Miiseik";

app.setName(NOMBRE);
app.setPath("userData", process.env.MI_ESPACIO_PERFIL || path.join(app.getPath("appData"), CARPETA));
if (process.platform === "win32") app.setAppUserModelId(ID_APP);

const PERFIL = app.getPath("userData");
const DATOS = path.join(PERFIL, "datos");
const AJUSTES = path.join(PERFIL, "ajustes.env");
const LOGS = path.join(DATOS, "logs");
const ESTADO_VENTANA = path.join(PERFIL, "ventana.json");

let ventana = null;
let servidor = null;
let puerto = 0;
let origen = ""; // la dirección de la app (APP_URL), por ejemplo http://localhost:47100
let saliendo = false;
let reinicios = [];
let authEnNavegador = 0; // cuándo se mandó por última vez una conexión (Google, Discord…) al navegador
let intentosCierre = 0;
const maximizadaAntes = new Map(); // id de ventana → si estaba maximizada antes de F11
let registro = null;
let actualizador = null;

if (!app.requestSingleInstanceLock()) {
  // Ya está abierta: la otra copia trae su ventana al frente (second-instance).
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!ventana) return;
    if (ventana.isMinimized()) ventana.restore();
    ventana.focus();
  });
  app.whenReady().then(iniciar);
}

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  saliendo = true;
});
app.on("will-quit", () => {
  if (servidor) {
    try {
      servidor.kill();
    } catch {
      /* ya terminó */
    }
  }
});
// Cualquier ventana que se abra (la principal o una de la app) sigue las mismas reglas.
app.on("web-contents-created", (_e, contenido) => protegerNavegacion(contenido));
// F11: pantalla completa (sin la barra de la ventana ni la de Windows) y vuelta, en cualquier ventana.
app.on("browser-window-created", (_e, v) => {
  v.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown" || input.key !== "F11" || input.alt || input.control || input.meta || input.shift) return;
    e.preventDefault();
    if (input.isAutoRepeat) return;
    if (!v.isFullScreen()) maximizadaAntes.set(v.id, v.isMaximized());
    v.setFullScreen(!v.isFullScreen());
  });
});

async function iniciar() {
  Menu.setApplicationMenu(null);
  fs.mkdirSync(DATOS, { recursive: true });
  log(`Abriendo ${NOMBRE} ${app.getVersion()} (Electron ${process.versions.electron}, Node ${process.versions.node})`);
  session.defaultSession.setPermissionRequestHandler((_wc, permiso, responder) => responder(PERMISOS.has(permiso)));
  session.defaultSession.setPermissionCheckHandler((_wc, permiso) => PERMISOS.has(permiso));
  prepararActualizaciones();
  crearVentana();
  try {
    await prepararServidor();
  } catch (e) {
    log(`No se pudo abrir: ${e.message}`);
    mostrarError(e.message);
  }
  actualizador.iniciar();
}

/* ---------- el servidor ---------- */

async function prepararServidor() {
  const ajustes = leerAjustes();
  const elegido = await elegirOrigen(ajustes);
  origen = elegido.origen;
  puerto = elegido.puerto;
  if (await ocupado(puerto)) {
    const otra = await salud(puerto);
    throw new Error(
      otra
        ? `Hay otra copia de ${NOMBRE} usando el puerto ${puerto} (¿la versión anterior, la que se abría en el navegador?). Cerrala y volvé a abrir ${NOMBRE}.`
        : `El puerto ${puerto} está ocupado por otro programa. Cerralo y volvé a abrir ${NOMBRE}.`,
    );
  }
  await esperarInstalacion();
  arrancarServidor(ajustes);
  await esperarYAbrir();
}

/**
 * Justo después de cerrar la app con una actualización descargada, el instalador sigue copiando
 * archivos unos segundos: si se abre en ese momento, se espera a que termine.
 */
async function esperarInstalacion() {
  const archivo = rutaServidor();
  const necesarios = [archivo, path.join(path.dirname(archivo), "node_modules", "next", "package.json")];
  const limite = Date.now() + 120_000;
  while (!necesarios.every((f) => fs.existsSync(f))) {
    if (Date.now() > limite) throw new Error(`Falta parte de ${NOMBRE}. Volvé a instalarla desde https://miiseik.pages.dev`);
    await esperar(1000);
  }
}

/** APP_URL de los ajustes; la primera vez, el primer puerto libre desde 47100, que queda guardado. */
async function elegirOrigen(ajustes) {
  if (ajustes.APP_URL) {
    const u = new URL(ajustes.APP_URL);
    return { origen: u.origin, puerto: Number(u.port) || (u.protocol === "https:" ? 443 : 80) };
  }
  for (let p = PUERTO_INICIAL; p < PUERTO_INICIAL + 50; p++) {
    if (await ocupado(p)) continue;
    const url = `http://localhost:${p}`;
    agregarAjuste("APP_URL", url);
    return { origen: url, puerto: p };
  }
  throw new Error(`No hay ningún puerto libre entre ${PUERTO_INICIAL} y ${PUERTO_INICIAL + 49}.`);
}

/** Documentos › «Miiseik documentos» (la carpeta Documentos de Windows, aunque esté en OneDrive o en otro disco). */
function carpetaDocumentos() {
  if (process.env.MIISEIK_DOCUMENTOS) return process.env.MIISEIK_DOCUMENTOS;
  try {
    return path.join(app.getPath("documents"), `${NOMBRE} documentos`);
  } catch {
    return path.join(app.getPath("home"), "Documents", `${NOMBRE} documentos`);
  }
}

function rutaServidor() {
  if (process.env.MI_ESPACIO_SERVIDOR) return process.env.MI_ESPACIO_SERVIDOR;
  if (app.isPackaged) return path.join(process.resourcesPath, "servidor", "server.js");
  return path.join(__dirname, "..", ".next-escritorio", "standalone", "server.js");
}

function arrancarServidor(ajustes) {
  const archivo = rutaServidor();
  if (!fs.existsSync(archivo)) throw new Error(`Falta el servidor de la app (${archivo}). Volvé a instalar ${NOMBRE}.`);
  const salida = logServidor();
  const env = {
    ...process.env,
    ...ajustes,
    NODE_ENV: "production",
    NODE_NO_WARNINGS: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    PORT: String(puerto),
    HOSTNAME: HOST,
    APP_URL: origen,
    DATA_DIR: DATOS,
    // En la app de escritorio los documentos están en esta PC (y, si se elige, también en Drive).
    STORAGE_MODE: "local",
    // Sin pantalla de inicio de sesión: se permite porque el servidor solo escucha en 127.0.0.1.
    ALLOW_LOCAL_MODE: "1",
    // Conexiones › Configurar guarda en ajustes.env y cierra el servidor para aplicarlo; acá se vuelve a abrir.
    MI_ESPACIO_SUPERVISED: "1",
    MI_ESPACIO_ENV_FILE: AJUSTES,
    MI_ESPACIO_ESCRITORIO: "1",
    // Lo social compara la versión con la mínima que pide la nube.
    MI_ESPACIO_VERSION: app.getVersion(),
    // La carpeta de documentos que se ve en el Explorador (una subcarpeta por cuenta).
    MIISEIK_DOCUMENTOS: carpetaDocumentos(),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  servidor = utilityProcess.fork(archivo, [], { cwd: path.dirname(archivo), env, stdio: "pipe", serviceName: `${NOMBRE} (servidor)` });
  log(`Servidor iniciado en ${origen} (puerto ${puerto})`);
  servidor.stdout?.on("data", (d) => salida.write(d));
  servidor.stderr?.on("data", (d) => salida.write(d));
  servidor.on("exit", (codigo) => {
    servidor = null;
    salida.write(`[${ahoraTexto()}] el servidor se cerró (código ${codigo})\n`);
    if (saliendo) return;
    const ahora = Date.now();
    reinicios = reinicios.filter((t) => ahora - t < 120_000);
    if (reinicios.length >= 6) {
      mostrarError("El servidor de la app se cerró varias veces seguidas.");
      return;
    }
    // 1, 2, 4, 8, 16 y 32 s: da tiempo, por ejemplo, a que termine de instalarse una actualización.
    const espera = 1000 * 2 ** reinicios.length;
    reinicios.push(ahora);
    setTimeout(() => {
      if (saliendo) return;
      try {
        arrancarServidor(leerAjustes());
        esperarYAbrir().catch((e) => mostrarError(e.message));
      } catch (e) {
        mostrarError(e.message);
      }
    }, espera);
  });
}

/** Espera a que el servidor conteste y, si la ventana todavía no muestra la app, la abre. */
async function esperarYAbrir() {
  const limite = Date.now() + 90_000;
  while (Date.now() < limite) {
    if (await salud(puerto)) {
      if (ventana && !ventana.isDestroyed() && !esDeLaApp(ventana.webContents.getURL())) await ventana.loadURL(`${origen}/`);
      return;
    }
    if (!servidor) return; // se cerró: el aviso de salida se encarga
    await esperar(300);
  }
  throw new Error("El servidor de la app no respondió a tiempo.");
}

async function salud(p) {
  try {
    const r = await fetch(`http://${HOST}:${p}/api/health`, { signal: AbortSignal.timeout(3000) });
    const cuerpo = await r.json();
    return cuerpo && cuerpo.app === "mi-espacio" ? cuerpo : null;
  } catch {
    return null;
  }
}

function ocupado(p) {
  return new Promise((resolver) => {
    const s = net.connect({ host: HOST, port: p });
    s.setTimeout(1500, () => (s.destroy(), resolver(false)));
    s.once("connect", () => (s.destroy(), resolver(true)));
    s.once("error", () => resolver(false));
  });
}

async function reintentar() {
  reinicios = [];
  if (servidor) {
    cargarEspera();
    esperarYAbrir().catch((e) => mostrarError(e.message));
    return;
  }
  cargarEspera();
  try {
    await prepararServidor();
  } catch (e) {
    mostrarError(e.message);
  }
}

/* ---------- la ventana ---------- */

function crearVentana() {
  const estado = leerJson(ESTADO_VENTANA) || {};
  ventana = new BrowserWindow({
    width: estado.width || 1280,
    height: estado.height || 820,
    minWidth: 720,
    minHeight: 480,
    show: false,
    title: NOMBRE,
    icon: rutaIcono(),
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1d" : "#ffffff",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: true, preload: path.join(__dirname, "preload.js") },
  });
  // Se maximiza ya visible: maximizada mientras estaba oculta, Electron en Windows después dice que
  // no lo está (isMaximized) y al cerrar se guardaba como no maximizada.
  ventana.once("ready-to-show", () => {
    ventana.show();
    if (estado.maximizada !== false) ventana.maximize();
  });
  cargarEspera();

  ventana.on("close", () => {
    try {
      const b = ventana.getNormalBounds();
      // En pantalla completa (F11) se guarda cómo estaba antes: la próxima vez abre así, no en pantalla completa.
      const maximizada = ventana.isFullScreen() ? maximizadaAntes.get(ventana.id) !== false : ventana.isMaximized();
      fs.writeFileSync(ESTADO_VENTANA, JSON.stringify({ width: b.width, height: b.height, maximizada }));
    } catch {
      /* no importa */
    }
  });
  ventana.on("closed", () => {
    ventana = null;
  });
  // Al volver de conectar un servicio en el navegador, Conexiones muestra el resultado.
  ventana.on("focus", () => {
    if (!authEnNavegador || Date.now() - authEnNavegador > 15 * 60_000) return;
    const actual = ventana.webContents.getURL();
    // Conexiones es una sección de Ajustes (?ajustes=conexiones); /conexiones queda por las versiones viejas.
    const url = esDeLaApp(actual) ? new URL(actual) : null;
    if (url && (url.pathname.startsWith("/conexiones") || url.searchParams.get("ajustes") === "conexiones")) {
      authEnNavegador = 0;
      ventana.webContents.reload();
    }
  });
  // Cerrar con un documento sin guardar: la página empieza a guardarlo y frena el cierre; se
  // vuelve a intentar enseguida y, si todavía no terminó, se pregunta.
  ventana.webContents.on("will-prevent-unload", (e) => {
    if (intentosCierre < 4) {
      intentosCierre++;
      setTimeout(() => ventana && ventana.close(), 900);
      return;
    }
    const r = dialog.showMessageBoxSync(ventana, {
      type: "warning",
      title: NOMBRE,
      message: "Todavía hay cambios sin guardar.",
      detail: "Si salís ahora, se pueden perder los últimos cambios del documento.",
      buttons: ["Salir igual", "Quedarme"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    intentosCierre = 0;
    if (r === 0) e.preventDefault();
  });
  ventana.webContents.on("render-process-gone", (_e, d) => {
    log(`La ventana se cerró sola (${d.reason}): se vuelve a cargar.`);
    if (!saliendo && ventana) ventana.webContents.reload();
  });
  ventana.webContents.on("context-menu", (_e, p) => menuContextual(p));
  if (process.env.MI_ESPACIO_DEPURAR === "1") {
    ventana.webContents.on("before-input-event", (_e, input) => {
      if (input.type === "keyDown" && input.key === "F12") ventana.webContents.toggleDevTools();
    });
  }
}

function protegerNavegacion(contenido) {
  contenido.setWindowOpenHandler(({ url }) => {
    if (esDeLaApp(url)) {
      return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, icon: rutaIcono(), backgroundColor: nativeTheme.shouldUseDarkColors ? "#1b1b1d" : "#ffffff" } };
    }
    abrirAfuera(url);
    return { action: "deny" };
  });
  contenido.on("will-navigate", (e, url) => {
    if (url.startsWith("file:") && url.includes("reintentar=1")) {
      e.preventDefault();
      reintentar();
      return;
    }
    if (esDeLaApp(url) || url.startsWith("file:") || url.startsWith("about:")) return;
    e.preventDefault();
    abrirAfuera(url);
  });
  // Un "Conectar" de la app pasa por el servidor, que redirige al servicio (Google, Discord, Steam):
  // eso se abre en el navegador de la persona.
  contenido.on("will-redirect", (e, url) => {
    if (esDeLaApp(url)) return;
    e.preventDefault();
    authEnNavegador = Date.now();
    abrirAfuera(url);
  });
}

function abrirAfuera(url) {
  if (!/^(https?:|mailto:)/i.test(url)) return;
  shell.openExternal(url).catch((e) => log(`No se pudo abrir ${url}: ${e.message}`));
}

function menuContextual(p) {
  const items = [];
  if (p.misspelledWord) {
    for (const s of (p.dictionarySuggestions || []).slice(0, 6)) items.push({ label: s, click: () => ventana.webContents.replaceMisspelling(s) });
    if (items.length) items.push({ type: "separator" });
  }
  if (p.isEditable) {
    items.push({ role: "cut", label: "Cortar", enabled: p.editFlags.canCut });
    items.push({ role: "copy", label: "Copiar", enabled: p.editFlags.canCopy });
    items.push({ role: "paste", label: "Pegar", enabled: p.editFlags.canPaste });
    items.push({ type: "separator" }, { role: "selectAll", label: "Seleccionar todo" });
  } else if (p.selectionText && p.selectionText.trim()) {
    items.push({ role: "copy", label: "Copiar" });
  }
  if (p.linkURL && !esDeLaApp(p.linkURL) && /^https?:/i.test(p.linkURL)) {
    if (items.length) items.push({ type: "separator" });
    items.push({ label: "Abrir el enlace en el navegador", click: () => abrirAfuera(p.linkURL) });
  }
  if (items.length && ventana) Menu.buildFromTemplate(items).popup({ window: ventana });
}

function cargarEspera() {
  if (ventana && !ventana.isDestroyed()) ventana.loadFile(path.join(__dirname, "cargando.html"), { query: { nombre: NOMBRE } });
}

function mostrarError(mensaje) {
  if (!ventana || ventana.isDestroyed()) return;
  ventana.loadFile(path.join(__dirname, "cargando.html"), { query: { nombre: NOMBRE, error: mensaje, registros: LOGS } });
}

/* ---------- actualizaciones ---------- */

/** Antes de la ventana: así Ajustes › Acerca de ya tiene a quién preguntarle. Empieza a buscar después. */
function prepararActualizaciones() {
  actualizador = crearActualizador({
    version: app.getVersion(),
    nombre: NOMBRE,
    habilitado: app.isPackaged && process.env.MI_ESPACIO_SIN_ACTUALIZAR !== "1",
    cargar: () => require("electron-updater").autoUpdater,
    log,
    avisar: (estado) => {
      if (ventana && !ventana.isDestroyed()) ventana.webContents.send("miiseik:actualizacion", estado);
    },
    antesDeInstalar: () => {
      saliendo = true;
    },
  });
  // Ajustes › Acerca de. Solo responde a la página de la app.
  const deLaApp = (e) => esDeLaApp(e.senderFrame?.url || "");
  ipcMain.handle("miiseik:actualizacion", (e) => (deLaApp(e) ? actualizador.estado() : null));
  ipcMain.handle("miiseik:buscar", (e) => (deLaApp(e) ? actualizador.buscar() : null));
  ipcMain.handle("miiseik:instalar", (e) => (deLaApp(e) ? actualizador.instalar() : null));
}

/* ---------- utilidades ---------- */

function esDeLaApp(url) {
  try {
    return !!origen && new URL(url).origin === origen;
  } catch {
    return false;
  }
}

function rutaIcono() {
  const propio = path.join(__dirname, "icono.ico");
  return fs.existsSync(propio) ? propio : path.join(__dirname, "..", "public", "icons", "app.ico");
}

/** ajustes.env: líneas CLAVE=valor, como .env.local (los # son comentarios). */
function leerAjustes() {
  const valores = {};
  let texto = "";
  try {
    texto = fs.readFileSync(AJUSTES, "utf8");
  } catch {
    return valores;
  }
  for (const linea of texto.split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(linea)) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(linea);
    if (!m) continue;
    let v = m[2].trim();
    const comillas = v[0] === '"' || v[0] === "'" ? v[0] : "";
    if (comillas && v.lastIndexOf(comillas) > 0) v = v.slice(1, v.lastIndexOf(comillas));
    else v = v.replace(/\s+#.*$/, "");
    valores[m[1]] = v;
  }
  return valores;
}

function agregarAjuste(clave, valor) {
  let texto = "";
  try {
    texto = fs.readFileSync(AJUSTES, "utf8");
  } catch {
    /* todavía no existe */
  }
  if (texto && !texto.endsWith("\n")) texto += "\n";
  fs.mkdirSync(PERFIL, { recursive: true });
  fs.writeFileSync(AJUSTES, `${texto}${clave}=${valor}\n`, { mode: 0o600 });
}

function logServidor() {
  fs.mkdirSync(LOGS, { recursive: true });
  const archivo = path.join(LOGS, "server.log");
  try {
    if (fs.statSync(archivo).size > 5 * 1024 * 1024) fs.renameSync(archivo, path.join(LOGS, "server.1.log"));
  } catch {
    /* todavía no existe */
  }
  return fs.createWriteStream(archivo, { flags: "a" });
}

function log(mensaje) {
  try {
    if (!registro) {
      fs.mkdirSync(LOGS, { recursive: true });
      const archivo = path.join(LOGS, "escritorio.log");
      try {
        if (fs.statSync(archivo).size > 2 * 1024 * 1024) fs.renameSync(archivo, path.join(LOGS, "escritorio.1.log"));
      } catch {
        /* todavía no existe */
      }
      registro = fs.createWriteStream(archivo, { flags: "a" });
    }
    registro.write(`[${ahoraTexto()}] ${mensaje}\n`);
  } catch {
    /* sin registro */
  }
}

function ahoraTexto() {
  return new Date().toLocaleString("es-AR", { hour12: false });
}

function leerJson(archivo) {
  try {
    return JSON.parse(fs.readFileSync(archivo, "utf8"));
  } catch {
    return null;
  }
}

function esperar(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
