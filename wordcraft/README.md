# WordCraft dentro de la app

La app usa la versión web oficial de WordCraft (`apps/wordcraft-web`, **v0.19.1**, la última estable,
del 25-nov-2026) compilada con un parche propio. El puente del lado de la app está en `src/client/editor/`
(`EditorProvider.tsx` y `pageHost.ts`).

## Cómo se integra: Page Host Mode (sin iframe)

Desde v0.16.0 hay dos modos de host (crate `craft-web-host`, hoy en craft-libs; hasta v0.19.1 solo sumó
el mensaje `attach-pdf`, que la app no usa). Desde v0.18 la web además pone `window.wordcraft` en la
página (la API de comandos que usa el lector de Favoritos); el editor sigue usando los eventos de abajo, y
desde el 29-nov también la API para las fuentes de la PC (`font.missing`, `font.add`:
`src/client/editor/systemFonts.ts`).

Desde v0.19 WordCraft muestra «Get the Missing Fonts» al abrir un documento cuyas fuentes no tiene (Aptos,
si no está instalada) y esa ventana se queda con el teclado hasta cerrarla. El editor carga antes las
fuentes por defecto que haya en la PC; el lector la cierra (`ui.closeDialog`).

| Modo | Cómo se activa | Cómo se comunican | En la app |
|---|---|---|---|
| **Page Host Mode** (nuevo en 0.16.0) | `<canvas id="wordcraft_canvas" data-host="page">` en la página de la app, y el módulo de WordCraft cargado ahí mismo | `CustomEvent` sobre el canvas | **predeterminado** |
| iframe | `/wordcraft/index.html?host=parent` en un `<iframe>` del mismo origen | `postMessage` | `WORDCRAFT_EMBED=iframe` en `.env.local` |

En Page Host Mode la app crea el canvas una vez (fuera del árbol de React, así sobrevive a la
navegación entre páginas), importa `wordcraft-web-<hash>.js` y lo inicia con su `.wasm`. El canvas se
posiciona encima del espacio del editor en la página del documento y se oculta en las demás.

Eventos usados (verificados en el código de `craft-web-host` y del parche):

| Evento | Sentido | Para qué |
|---|---|---|
| `wordcraft:ready` | editor → app | el editor arrancó; la app le manda el documento |
| `wordcraft:open {name, bytes}` | app → editor | abrir el documento (reemplaza al anterior: un documento por editor) |
| `wordcraft:save {name, bytes, saveAs}` | editor → app | Guardar / Guardar como / Exportar: la app lo guarda donde corresponde |
| `wordcraft:dirty {dirty}` | editor → app | hay o no cambios sin guardar |
| `wordcraft:failed {error}` | editor → app | el editor no pudo arrancar (por ejemplo, sin WebGPU ni WebGL2); en 0.16.0 la versión web solo lo envía en ese caso: un archivo que no puede abrir lo informa en su propia ventana |
| `wordcraft:autosave {delayMs}` | editor → app | (parche) esta build guarda sola |
| `wordcraft:flush` | app → editor | (parche) guardar ya |
| `wordcraft:theme {theme}` | app → editor | (parche) tema claro/oscuro/sistema, en vivo |
| `wordcraft:viewonly {value}` | app → editor | (parche) antes de `wordcraft:open`: `true` abre el próximo documento solo para leer (expositor de otra persona) |

## El parche `patches/0001-host-autosave.patch`

Solo toca `apps/wordcraft-web` y unas líneas de `crates/ui-egui`; no toca el motor de documentos.

- **Guardado automático por la página** (`data-autosave="<ms>"` en el canvas, o `autosave=<ms>` en la URL
  del iframe): tras esa pausa sin editar ejecuta `file.save`, que entrega el archivo con `wordcraft:save`
  (lo mismo que Ctrl+S). Una edición solo programa el guardado; un documento con cambios sin guardar
  siempre programa uno (así no se pierden acciones sueltas como un Supr o un Ctrl+B tras guardar).
- **El interruptor «Autoguardado» de WordCraft** aparece encendido, con la explicación de que la app que
  lo contiene guarda cada cambio. Antes mostraba «AutoSave no está disponible en el navegador», que es el
  error que aparecía al guardar.
- **Un documento por editor**: al abrir otro documento desde la app se cierran los anteriores sin
  preguntar (la app ya guardó lo pendiente), en lugar de abrirlo en una ventana más.
- **Tema en vivo** (`wordcraft:theme`) mediante el comando `ui.theme` de WordCraft.
- **Solo lectura** (`wordcraft:viewonly`): el documento que se abre después queda protegido con
  «Restringir edición › Solo lectura» de WordCraft (comando `review.restrict`) con una contraseña al
  azar que nadie conoce, y el autoguardado se apaga hasta que se abra uno editable. Escribir, pegar o
  dar formato no hace nada; la app además descarta cualquier archivo que el editor le entregue.
- **Diccionarios de ortografía en español incluidos** (`dictionaries/es`, de LibreOffice/RLA-ES, licencia
  MPL; ver `dictionaries/es/README.md`). El navegador no puede descargar Language packs ni leer
  diccionarios instalados, así que la build los trae adentro y se los entrega a `craft-proof` al iniciar
  (~0,3 s): España ← es_ES; Argentina, Latinoamérica y Uruguay ← es_AR; México ← es_MX.

`patches/0002-craft-i18n-es.patch` agrega la traducción al español de la única frase nueva.

Historial: la primera versión del parche (7-nov) perdía ediciones de una sola acción justo después de un
guardado; corregido el 8-nov. El 18-nov se adaptó a v0.18.1 (mismo comportamiento: solo cambió el
contexto de `web.rs`, que en 0.18 instala `window.wordcraft`, y `Cargo.lock`). El 29-nov se llevó a
v0.19.1: solo cambió la línea de versión del contexto de `Cargo.lock`.

## Instalar

| Comando | Resultado |
|---|---|
| `npm run wordcraft:editor` | **Lo más simple:** instala esta misma build ya compilada desde los Releases del repositorio (`wordcraft-editor-<versión>.zip`, verificada por SHA-256; `scripts/install-editor.mjs`). Con el repositorio privado, el zip se baja desde la web de GitHub y el comando lo encuentra en Descargas. Al publicar una build nueva: subirla como Release `editor-<versión>` y actualizar `PINNED` en el script. |
| `npm run wordcraft:build` | `wordcraft/build.mjs` (solo Node: sin bash ni git, anda en Windows). Baja de GitHub el código de la versión fijada (v0.19.1) y craft-i18n, aplica los parches y los diccionarios, compila e instala. Necesita Rust (`rustup`, objetivo `wasm32-unknown-unknown`) y `wasm-bindgen-cli` 0.2.129; `wasm-opt` (binaryen) es opcional. `-- --sin-instalar` deja el resultado en `wordcraft/build/dist` sin tocar `public/wordcraft`. |
| `npm run wordcraft:install` | Versión oficial sin modificar (bash; verifica su SHA-256). Sin guardado automático ni diccionarios en español: la app pide Ctrl+S. |

`build.sh` hace lo mismo que `build.mjs` en Linux o macOS con git.

### En esta PC (Windows, 18-nov-2026)

- Rust 1.100 con `rustup`, host **`x86_64-pc-windows-gnu`** (no hace falta Visual Studio: enlaza solo)
  y el objetivo `wasm32-unknown-unknown`. Quedó en `%USERPROFILE%\.cargo` y `%USERPROFILE%\.rustup`.
- `wordcraft/build/tools/`: `wasm-bindgen.exe` 0.2.129 y `binaryen/` (wasm-opt, version_133), bajados
  de sus páginas oficiales en GitHub con `tools/herramientas.mjs`.
- Primera compilación: unos 8 min de Cargo más el `wasm-opt`, que es lo más lento; las siguientes son
  incrementales (Cargo guarda su trabajo en `wordcraft/build/target`, varios GB).
- Registro de la última compilación: `wordcraft/build/compilar.log`.

### Para la próxima versión de WordCraft

1. Cambiar `VERSION` en `build.mjs` (y en `build.sh`).
2. `npm run wordcraft:build -- --sin-instalar`. Si dice que el parche no encaja, hay que adaptarlo a la
   versión nueva (lo hace Claude con git: aplicar el parche en la versión vieja y llevarlo a la nueva).
3. Probar y, si anda, `npm run wordcraft:build` para instalarlo.

Cada opción deja `public/wordcraft/build.json` indicando qué versión está instalada.
Después de cambiar el editor, reiniciá el servidor (`npm start` lee `public/` al arrancar).

## Servirlo

- `.wasm` como `application/wasm` (Next ya lo hace) y comprimido: ~62 MB sin comprimir, ~22 MB con gzip.
  Los archivos llevan hash en el nombre y se cachean para siempre (`next.config.ts`).
- HTTPS o `http://localhost`: WebGPU y el portapapeles solo funcionan en contexto seguro.
- La CSP de la app permite `wasm-unsafe-eval` (lo necesita el WebAssembly en la propia página).

## Detalle importante del modo sin iframe

WordCraft recibe el texto de IME, teclas muertas, dictado y teclados táctiles por un `<input>` oculto de
1 px que pone junto al canvas. En la página de la app, los estilos generales de los campos de texto
(relleno + `box-sizing: border-box`) lo dejaban sin ancho útil y el navegador devolvía el cursor al
principio después de cada carácter acentuado, así que el texto llegaba desordenado. `globals.css` le
devuelve los estilos por defecto (`.editor-host input { all: revert; }`). Si se cambian los estilos de
`input`, hay que mantener esa regla.
