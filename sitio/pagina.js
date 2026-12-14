/*
 * Miiseik · página de descarga. Sin librerías.
 * Apunta los botones «Descargar» al instalador más nuevo de GitHub (versiones con etiqueta v1.2.3)
 * y pone la versión y el peso debajo. Sin respuesta de GitHub, los botones siguen yendo a la
 * página de versiones.
 * Desde miiseik.pages.dev lleva a miiseik.online, solo si el dominio sigue siendo de Miiseik
 * (contesta /dominio.json). Si el dominio no se renueva, pages.dev sigue andando como siempre.
 */
(() => {
  const REPO = "pantuflonn/mi-espacio";
  const DOMINIO = "miiseik.online";

  if (location.hostname === "miiseik.pages.dev") {
    fetch(`https://${DOMINIO}/dominio.json`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && d.miiseik === true) location.replace(`https://${DOMINIO}${location.pathname}${location.search}${location.hash}`);
      })
      .catch(() => {
        /* sin dominio: se queda acá */
      });
  }

  const alEmpezar = (fn) =>
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn();

  alEmpezar(() => {
    descarga().catch((e) => console.error(e));
  });

  async function descarga() {
    const botones = document.querySelectorAll("[data-descarga]");
    const metas = document.querySelectorAll("[data-version]");
    if (!botones.length) return;
    const CLAVE = "miiseik-pagina:version";
    let info;
    try {
      const guardado = JSON.parse(sessionStorage.getItem(CLAVE) || "null");
      if (guardado && Date.now() - guardado.t < 10 * 60 * 1000) info = guardado.info;
    } catch {
      /* sin sessionStorage */
    }
    if (info === undefined) {
      info = await ultimaVersion();
      try {
        if (info) sessionStorage.setItem(CLAVE, JSON.stringify({ t: Date.now(), info }));
      } catch {
        /* no importa */
      }
    }
    if (info && info.url) {
      botones.forEach((b) => b.setAttribute("href", info.url));
      metas.forEach((m) => (m.textContent = `Gratis · Windows 10 y 11 · versión ${info.version} · ${info.mb} MB`));
    } else if (info && info.ninguna) {
      botones.forEach((b) => {
        b.removeAttribute("href");
        b.setAttribute("aria-disabled", "true");
        b.textContent = "Disponible muy pronto";
      });
      metas.forEach((m) => (m.textContent = "La primera versión sale muy pronto."));
    }
  }

  async function ultimaVersion() {
    try {
      const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, {
        headers: { Accept: "application/vnd.github+json" },
      });
      if (!r.ok) return null;
      const lista = await r.json();
      for (const rel of lista) {
        if (rel.draft || rel.prerelease || !/^v\d/.test(rel.tag_name)) continue;
        const exe = (rel.assets || []).find((a) => /\.exe$/i.test(a.name));
        if (exe) {
          return { url: exe.browser_download_url, version: rel.tag_name.replace(/^v/, ""), mb: Math.round(exe.size / 1048576) };
        }
      }
      return { ninguna: true };
    } catch {
      return null;
    }
  }
})();
