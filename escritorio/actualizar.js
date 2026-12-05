// Actualizaciones de Miiseik (electron-updater, desde los Releases de GitHub).
//
// Como siempre: busca al abrir y cada 6 horas, baja la versión nueva en segundo plano y la instala
// cuando se cierra la app. Además, Ajustes › Acerca de muestra en qué está (versión, buscando, al
// día, bajando, lista) y tiene «Actualizar ahora»: cierra la app, instala y la vuelve a abrir sola.
// Si se toca mientras todavía baja, se instala apenas termina.
//
// Está aparte de main.js para poder probarlo sin Electron (tests/unit/actualizar.test.ts).
"use strict";

const CADA = 6 * 60 * 60 * 1000;

/**
 * @param {object} o
 * @param {string} o.version la versión instalada
 * @param {() => any} o.cargar devuelve el autoUpdater de electron-updater (o tira si no está)
 * @param {boolean} o.habilitado false en la app sin empaquetar o con MI_ESPACIO_SIN_ACTUALIZAR=1
 * @param {(m: string) => void} o.log
 * @param {(estado: object) => void} o.avisar se llama con cada cambio (para la ventana)
 * @param {string} o.nombre el nombre de la app, para la notificación de Windows
 * @param {() => void} [o.antesDeInstalar] por ejemplo, marcar que la app se está cerrando
 */
function crearActualizador(o) {
  /** @type {any} */
  let updater = null;
  let intervalo = null;
  let instalarAlTerminar = false;
  const estado = {
    version: o.version,
    /** sin-actualizador | inactivo | buscando | al-dia | descargando | lista | instalando | error */
    estado: "inactivo",
    nueva: null,
    progreso: null,
    error: null,
    revisado: null,
    instalarAlTerminar: false,
  };

  const cambiar = (cambios) => {
    Object.assign(estado, cambios, { instalarAlTerminar });
    try {
      o.avisar({ ...estado });
    } catch (e) {
      o.log(`[actualizar] no se pudo avisar a la ventana: ${e.message}`);
    }
  };

  if (!o.habilitado) {
    estado.estado = "sin-actualizador";
  } else {
    try {
      updater = o.cargar();
    } catch (e) {
      o.log(`Sin actualizaciones automáticas: ${e.message}`);
      estado.estado = "sin-actualizador";
    }
  }

  if (updater) {
    const decir = (m) => o.log(`[actualizar] ${m}`);
    updater.logger = { info: decir, warn: decir, error: decir, debug: () => {} };
    updater.on("checking-for-update", () => cambiar({ estado: "buscando", error: null }));
    updater.on("update-not-available", () => {
      instalarAlTerminar = false;
      cambiar({ estado: "al-dia", nueva: null, progreso: null, revisado: Date.now() });
    });
    updater.on("update-available", (info) => cambiar({ estado: "descargando", nueva: info?.version ?? null, progreso: 0, revisado: Date.now() }));
    updater.on("download-progress", (p) => {
      const pct = Math.max(0, Math.min(100, Math.round(p?.percent ?? 0)));
      if (estado.estado !== "descargando" || pct !== estado.progreso) cambiar({ estado: "descargando", progreso: pct });
    });
    updater.on("update-downloaded", (info) => {
      cambiar({ estado: "lista", nueva: info?.version ?? estado.nueva, progreso: 100 });
      if (instalarAlTerminar) instalar();
    });
    updater.on("error", (err) => {
      // Un error mientras ya hay una versión lista (por ejemplo, al volver a buscar sin internet) no la pierde.
      if (estado.estado === "lista") return;
      instalarAlTerminar = false;
      cambiar({ estado: "error", error: explicar(err), progreso: null });
    });
  }

  const aviso = { title: `Hay una versión nueva de ${o.nombre}`, body: "La versión {version} se instala sola cuando cierres la app." };

  /** Busca (y, si hay, baja) una versión nueva. No hace nada si ya está en eso o ya hay una lista. */
  function buscar() {
    if (!updater) return Promise.resolve({ ...estado });
    if (["buscando", "descargando", "lista", "instalando"].includes(estado.estado)) return Promise.resolve({ ...estado });
    cambiar({ estado: "buscando", error: null });
    return Promise.resolve()
      .then(() => updater.checkForUpdatesAndNotify(aviso))
      .then((r) => {
        // Sin Releases publicados, o en una app que no busca: no llega ningún evento.
        if (estado.estado === "buscando" && !r) {
          instalarAlTerminar = false;
          cambiar({ estado: "al-dia", revisado: Date.now() });
        }
        return { ...estado };
      })
      .catch((e) => {
        o.log(`[actualizar] ${e.message}`);
        if (estado.estado !== "lista") cambiar({ estado: "error", error: explicar(e), progreso: null });
        return { ...estado };
      });
  }

  /** «Actualizar ahora»: si ya bajó, cierra, instala y abre; si está bajando, lo hace al terminar; si no, busca. */
  function instalar() {
    if (!updater) return { ...estado };
    if (estado.estado === "lista") {
      o.log(`[actualizar] Instalando ${estado.nueva} ahora (pedido desde Ajustes).`);
      instalarAlTerminar = false;
      cambiar({ estado: "instalando" });
      try {
        if (o.antesDeInstalar) o.antesDeInstalar();
        // Silencioso y volviendo a abrir la app al terminar.
        updater.quitAndInstall(true, true);
      } catch (e) {
        cambiar({ estado: "error", error: explicar(e) });
      }
      return { ...estado };
    }
    instalarAlTerminar = true;
    if (estado.estado === "descargando") cambiar({});
    else buscar();
    return { ...estado };
  }

  function iniciar() {
    if (!updater) return;
    buscar();
    intervalo = setInterval(buscar, CADA);
    if (intervalo.unref) intervalo.unref();
  }

  function detener() {
    if (intervalo) clearInterval(intervalo);
    intervalo = null;
  }

  return { iniciar, detener, buscar, instalar, estado: () => ({ ...estado }) };
}

/** Un error del actualizador en palabras para la persona. */
function explicar(err) {
  const m = String(err?.message ?? err ?? "");
  if (/net::|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|socket hang up/i.test(m)) return "No hay conexión a internet.";
  if (/\b(403|429)\b|rate limit/i.test(m)) return "GitHub no respondió (demasiados pedidos). Probá más tarde.";
  if (/\b404\b|latest\.yml|Cannot find/i.test(m)) return "Todavía no hay una versión publicada para descargar.";
  if (/sha512|checksum|signature/i.test(m)) return "La descarga llegó dañada. Se va a volver a intentar.";
  return "No se pudo buscar la actualización. Se vuelve a intentar sola más tarde.";
}

module.exports = { crearActualizador, explicar };
