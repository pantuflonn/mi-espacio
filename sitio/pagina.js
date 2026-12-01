/*
 * Miiseik · download page. No libraries.
 * - Scales the pictures of the app (built in HTML at the app's own size) to the page's width.
 * - The sheet you can write on: it saves itself 2 seconds after you stop typing, like the app.
 * - Points the download buttons at the newest installer on GitHub (releases tagged v1.2.3).
 * - Entrances as each section comes in, and two small moves tied to the scroll.
 */
document.documentElement.classList.replace("sin-js", "js");

(() => {
  const REPO = "pantuflonn/mi-espacio";
  const quieto = window.matchMedia("(prefers-reduced-motion: reduce)");
  const chico = window.matchMedia("(max-width: 640px)");

  const alEmpezar = (fn) =>
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", fn) : fn();

  alEmpezar(() => {
    for (const paso of [escalar, hoja, descarga, entradas, movimiento]) {
      try {
        paso();
      } catch (e) {
        // Never leave content hidden because one part failed.
        document.querySelectorAll("[data-entra]").forEach((el) => el.classList.add("visto"));
        console.error(e);
      }
    }
  });

  /* ---------- the pictures of the app ---------- */
  function escalar() {
    const figuras = [...document.querySelectorAll("[data-escala]")];
    const anchos = new WeakMap();
    const medir = (fig, forzar) => {
      const ancho = fig.clientWidth;
      if (!forzar && anchos.get(fig) === ancho) return;
      anchos.set(fig, ancho);
      const lienzo = fig.querySelector(".pantalla__lienzo");
      const base = Number((chico.matches && fig.dataset.escalaChica) || fig.dataset.escala);
      const s = ancho / base;
      fig.style.setProperty("--s", s.toFixed(4));
      const recorte = Number((chico.matches && fig.dataset.altoChico) || fig.dataset.alto || 0);
      fig.style.height = `${Math.round((recorte || lienzo.offsetHeight) * s)}px`;
    };
    const ro = new ResizeObserver((cambios) => cambios.forEach((c) => medir(c.target)));
    figuras.forEach((f) => ro.observe(f));
    chico.addEventListener("change", () => figuras.forEach((f) => medir(f, true)));
    // The text inside wraps differently once the fonts arrive.
    document.fonts?.ready.then(() => figuras.forEach((f) => medir(f, true)));
  }

  /* ---------- the sheet ---------- */
  function hoja() {
    const texto = document.getElementById("hoja-texto");
    if (!texto) return;
    const estado = document.getElementById("hoja-estado");
    const mensaje = estado.querySelector(".u-estado__texto");
    const palabras = document.getElementById("hoja-palabras");
    const CLAVE = "miiseik-pagina:hoja";
    let espera = 0;

    const hora = (ms) => new Date(ms).toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
    const poner = (cual, que) => {
      estado.dataset.estado = cual;
      if (mensaje.textContent !== que) mensaje.textContent = que;
    };
    const contar = () => {
      const n = (texto.value.trim().match(/\S+/g) || []).length;
      palabras.textContent = n === 1 ? "1 palabra" : `${n} palabras`;
    };
    const guardar = () => {
      clearTimeout(espera);
      poner("saving", "Guardando en este navegador…");
      window.setTimeout(() => {
        const ahora = Date.now();
        try {
          localStorage.setItem(CLAVE, JSON.stringify({ texto: texto.value, cuando: ahora }));
          poner("saved", `Guardado en este navegador · ${hora(ahora)}`);
        } catch {
          poner("error", "No se pudo guardar en este navegador");
        }
      }, 350);
    };

    try {
      const previo = JSON.parse(localStorage.getItem(CLAVE) || "null");
      if (previo && typeof previo.texto === "string" && previo.texto) {
        texto.value = previo.texto;
        poner("saved", `Guardado en este navegador · ${hora(previo.cuando)}`);
      }
    } catch {
      /* storage off: the sheet still works, it just forgets */
    }
    contar();

    texto.addEventListener("input", () => {
      contar();
      poner("dirty", "Cambios sin guardar…");
      clearTimeout(espera);
      espera = window.setTimeout(guardar, 2000);
    });
    texto.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        guardar();
      }
    });
  }

  /* ---------- download ---------- */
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
      /* no session storage */
    }
    if (info === undefined) {
      info = await ultimaVersion();
      try {
        if (info) sessionStorage.setItem(CLAVE, JSON.stringify({ t: Date.now(), info }));
      } catch {
        /* ignore */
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
    // Without an answer from GitHub the buttons keep pointing at the releases page.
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

  /* ---------- entrances ---------- */
  function entradas() {
    const bloques = document.querySelectorAll("main > section, footer");
    const mostrar = (bloque) =>
      bloque.querySelectorAll("[data-entra]").forEach((el, i) => {
        el.style.setProperty("--i", String(Math.min(i, 9)));
        el.classList.add("visto");
      });
    if (quieto.matches || !("IntersectionObserver" in window)) {
      bloques.forEach(mostrar);
      return;
    }
    const io = new IntersectionObserver(
      (vistos) =>
        vistos.forEach((v) => {
          if (!v.isIntersecting) return;
          mostrar(v.target);
          io.unobserve(v.target);
        }),
      { rootMargin: "0px 0px -10% 0px", threshold: 0.05 },
    );
    bloques.forEach((b) => io.observe(b));
  }

  /* ---------- moves tied to the scroll ---------- */
  function movimiento() {
    const pantalla = document.querySelector(".pantalla--inicio");
    const fila = document.querySelector(".tira__fila");
    let pendiente = false;
    const pintar = () => {
      pendiente = false;
      if (quieto.matches) return;
      const alto = window.innerHeight;
      if (pantalla) {
        // The window starts a little low and settles into place over the first screen of scroll.
        const p = Math.min(1, window.scrollY / (alto * 0.8));
        pantalla.style.setProperty("--subida", `${((1 - p) * 24).toFixed(1)}px`);
      }
      if (fila) {
        const r = fila.getBoundingClientRect();
        const p = Math.min(1, Math.max(0, (alto - r.top) / (alto + r.height)));
        fila.style.setProperty("--deriva", `${(-p * 180).toFixed(1)}px`);
      }
    };
    window.addEventListener(
      "scroll",
      () => {
        if (pendiente) return;
        pendiente = true;
        window.requestAnimationFrame(pintar);
      },
      { passive: true },
    );
    pintar();
  }
})();
