# Arquitectura y análisis técnico (Etapa 1)

## 1. WordCraft (storytold/wordcraft)

Analizado en la versión publicada **v0.16.0** (6-nov-2026) y en `main`.

| Aspecto | Resultado |
|---|---|
| Licencia | MIT o Apache-2.0, a elección. Se puede modificar y redistribuir. La marca ArtCraft (`docs/brand/`) no está incluida. |
| Lenguaje | Rust (edición 2024, Rust ≥ 1.95), sin Electron. Interfaz con egui sobre la GPU. |
| Arquitectura | Capas: `geom` → `doc`, `fonts`, `proof` → `layout`, `docx`, `formats` → `render`, `pdf` → `engine` (sesión, deshacer, 422 comandos) → `mcp` → `ui-egui`. Apps: `wordcraft` (escritorio), `wordcraft-cli`, `wordcraft-web`. |
| Versión web | `apps/wordcraft-web`: la misma interfaz que el escritorio, corriendo con el runner web de eframe (WebGPU, o WebGL2 como respaldo). Compilación con Trunk (`trunk build --release`) a `wasm32-unknown-unknown`, wasm-bindgen, wasm-opt `-Oz`. |
| Tamaño | ~62 MB de WebAssembly sin comprimir (incluye los diccionarios en español); ~22 MB con gzip, que es como lo sirve la app. Se cachea en el navegador (nombres con hash). |
| Dependencias de la web | eframe/egui (fork de storytold), wgpu, craft-libs (`craft-web-host`, `craft-proof`, `craft-pdf`), craft-i18n opcional para traducciones (la interfaz sale en español si el navegador está en español). |
| Formatos | Abre y guarda .docx (OOXML), .odt, .rtf, .html, .md, .tex, .txt; abre .doc (97-2003); **exporta** PDF con texto seleccionable y PNG. **No abre PDF** (su propia tabla de paridad lo marca 0%). |
| Madurez | Alpha. Sus autores estiman ~60% listo para trabajo real; para beta falta probar con DOCX reales, conservar gráficos/SmartArt en ida y vuelta, fidelidad de paginación, estabilidad e impresión nativa. |

### Interfaces de comunicación que existen realmente

No hay una API para React ni una librería JS. Lo que hay:

1. **Modo host (`craft-web-host`)**, el único disponible en la versión web, en dos variantes:
   - **Page Host Mode** (nuevo en 0.16.0, el que usa la app): `data-host="page"` en un
     `<canvas id="wordcraft_canvas">` de la propia página; los mensajes son `CustomEvent` sobre ese canvas.
   - `?host=parent` dentro de un `<iframe>` **del mismo origen**; los mensajes van por `postMessage`
     (queda disponible con `WORDCRAFT_EMBED=iframe`).

   Los mensajes son los mismos en los dos:
   - `wordcraft:ready` (editor → página): listo para recibir un documento.
   - `wordcraft:open {name, bytes}` (página → editor): abrir como Archivo › Abrir.
   - `wordcraft:save {name, saveAs, bytes}` (editor → página): cada archivo que el editor
     descargaría (Guardar, Guardar como, Exportar PDF/PNG). `saveAs` indica si el archivo pasa a ser
     el documento (Guardar como a un formato completo) o es solo una copia (PDF, texto).
   - `wordcraft:dirty {dirty}` y `wordcraft:failed {error}` (en la web, solo si el editor no pudo arrancar).
2. **Comandos / control JSON / MCP / CLI**: existen en escritorio (`--control`, `wordcraft-cli mcp`),
   **no en la versión web** (no hay canal TCP en el navegador, y la web no instala `craft-web-api`).

### Problema encontrado: no hay guardado automático en la web

`WordApp::autosave_block()` devuelve `Browser` siempre que hay un servicio de descarga, y el modo host
lo instala: la versión web **nunca guarda sola**, y la página no puede pedirle los bytes; solo los
recibe cuando el usuario guarda. Para cumplir el requisito sin reemplazar el editor se escribió un
**parche pequeño** (`wordcraft/patches/0001-host-autosave.patch`, ~150 líneas, solo en
`apps/wordcraft-web`, sin tocar el motor):

- `data-autosave="<ms>"` en el canvas (o `&autosave=<ms>` en la URL del iframe): el editor ejecuta
  `file.save` cuando el usuario hace una pausa de esa duración (cuenta teclas, texto, pegar/cortar, IME y
  clics; mover el mouse no la demora).
- Mensaje `wordcraft:flush` (página → editor): guarda ya (antes de cerrar, al ocultar la pestaña,
  botón «Guardar ahora»). En modo iframe solo se acepta del padre del mismo origen, como el resto.
- Mensaje `wordcraft:autosave {delayMs}` (editor → página): avisa que esta build guarda sola.
- Mensaje `wordcraft:theme {theme}` (página → editor): tema claro/oscuro/sistema, aplicado en vivo.
- Mensaje `wordcraft:viewonly {value}` (página → editor): abrir el próximo documento solo para leer.
- El interruptor «Autoguardado» de WordCraft se muestra encendido (antes decía que no estaba disponible
  en el navegador); un documento por editor; diccionarios de ortografía en español incluidos.
  Detalle en `wordcraft/README.md`.

Con la build oficial sin parche la app detecta que no llega `wordcraft:autosave`, lo informa y
funciona con Ctrl+S. El editor nunca se reemplaza en silencio.

## 2. ScyllaDB CPP RS Driver (scylladb/cpp-rs-driver)

| Aspecto | Resultado |
|---|---|
| Qué es | Envoltorio en C/C++ (API compatible con el driver de DataStax, `cassandra.h`) sobre el driver de Rust de ScyllaDB (`scylla` v1.9). Se compila con CMake a `.so`/`.a`. |
| Licencia | **LGPL-2.1** (más restrictiva que el resto del proyecto). |
| Estado | «Work in progress» según su README. |
| Encaje con la app | Malo. El backend es Node.js: usarlo exigiría escribir un addon nativo (N-API) sobre la API C. ScyllaDB es una base distribuida pensada para clústeres y gran volumen; acá hay una persona y unos cientos de registros de metadatos. |

**Decisión: no se incorpora.** Si en el futuro hiciera falta ScyllaDB (por ejemplo, muchos usuarios),
convendría usar directamente el driver nativo de Rust (`scylla`) desde un servicio en Rust, o el driver
de Node para Cassandra/Scylla, no este envoltorio C/C++ pensado para aplicaciones C/C++ existentes.

## 3. Arquitectura elegida

```
Navegador                                         Servidor (Next.js, Node)                 Google
┌──────────────────────────────────────┐         ┌──────────────────────────────┐        ┌───────────┐
│ React: Home, Carpeta, Buscar, Ajustes│  HTTPS  │ API /api/**  (sesión, origen)│ OAuth  │ Drive v3  │
│ EditorProvider ─ canvas WordCraft ───┼────────▶│ workspace.ts (reglas)        ├───────▶│ (drive.   │
│   CustomEvent (Page Host + parche)   │         │ storage/drive.ts             │        │  file)    │
│ Cola local IndexedDB + SyncManager   │         │ SQLite: metadatos, sesiones, │        │ Gmail     │
└──────────────────────────────────────┘         │ tokens cifrados              │        │ (send)    │
                                                 └──────────────────────────────┘        └───────────┘
```

- **Next.js 16 + React 19 + TypeScript**. Páginas en el cliente; la API en route handlers de Node.
- **Google Drive como almacenamiento principal**: documentos e imágenes de portada están solo en Drive.
  El servidor no guarda copias (salvo una caché de portadas, derivada y descartable).
- **SQLite** (el módulo `node:sqlite` incluido en Node, sin compilar nada) para metadatos: carpetas,
  orden, portadas, recientes, versión de cada documento, preferencias, sesiones y tokens. Elegida por ser
  un archivo, sin servidor aparte, ideal para una persona. Node la marca todavía como experimental (avisa
  al arrancar), pero evita depender de un módulo nativo que en Windows exige herramientas de compilación. La capa está aislada (`db.ts`, `workspace.ts`) por si algún día conviene PostgreSQL.
- **Estructura en Drive** (todo creado por la app, así alcanza el permiso `drive.file`):
  ```
  Mi Espacio de Trabajo/            appProperties wsRole=root
    _portadas/                      wsRole=covers  (folder-<id>.webp, document-<id>.webp)
    <carpeta de la app>/            wsRole=folder, wsId, wsSort, wsCover
      <documento>.docx              wsRole=document, wsId, wsSort, wsCover
  ```
  Los `appProperties` (privados de la app) guardan id, orden y portada. Con ellos **la base se puede
  reconstruir desde Drive** si se pierde (servidor nuevo): se hace sola al iniciar sesión, y también desde
  Ajustes › «Traer cambios hechos en Drive», que además detecta renombres, borrados y ediciones hechas
  directamente en Drive.
- **Los documentos no se convierten** a Google Docs: un .docx sigue siendo .docx en Drive.
- **Portadas**: se reducen en el navegador (lado mayor 1200 px, WebP) y se suben a `_portadas`.
  Cambiar una portada nunca toca el contenido del documento.

## 4. Flujo de apertura y guardado

1. Abrir: `POST /api/documents/:id/editing` registra la sesión de edición (y avisa si otro
   dispositivo tiene el documento abierto en los últimos 45 s). La primera vez, la página carga
   WordCraft en su canvas (después sigue cargado mientras la pestaña esté abierta); con
   `wordcraft:ready` la app descarga el archivo de Drive (con su número de versión) y manda
   `wordcraft:open`. Si en este navegador quedaron cambios sin subir de ese documento, se abren esos.
2. Editar: WordCraft avisa `wordcraft:dirty`; el indicador muestra «Cambios sin guardar…».
3. Guardar: tras la pausa, WordCraft manda `wordcraft:save`. La app **primero lo escribe en IndexedDB**
   (sobrevive a cerrar la pestaña o un corte) y después lo sube:
   `PUT /api/documents/:id/content?baseVersion=N`.
4. El servidor (uno por documento a la vez) compara `baseVersion` con la versión guardada y el
   `headRevisionId` de Drive con el que conoce. Si coinciden, sube el archivo a Drive y suma una versión.
   La primera vez en cada sesión de edición marca la versión anterior como «conservar para siempre» en Drive.
5. Si no coinciden (409): otra sesión guardó antes, o alguien cambió el archivo en Drive. **No se pisa**:
   el trabajo se guarda como «Documento (copia en conflicto fecha)» en la misma carpeta y el editor sigue
   sobre esa copia, con un aviso.
6. Sin conexión o Drive caído: reintentos con espera creciente (hasta 60 s) y al volver la conexión;
   lo pendiente se lista en el Home con «Reintentar», «Descargar copia» y «Descartar».
7. Guardar como (a .docx/.odt/.rtf) crea un documento nuevo en la carpeta y el editor pasa a él;
   exportar a PDF/PNG/MD/TXT guarda la exportación junto al documento (reemplazando la anterior del mismo nombre).

## 5. Seguridad

- Inicio de sesión con Google (OpenID Connect): código de autorización + **PKCE**, `state` de un solo
  uso con 10 min de vida y `nonce`; del ID token se verifican audiencia, emisor, vencimiento, nonce y
  correo verificado. La cuenta se identifica por el `sub` de Google (no por el correo).
- Permisos mínimos y separados: iniciar sesión pide solo `openid email profile` y no guarda tokens;
  Drive (`drive.file`, solo archivos creados por la app) y Gmail (`gmail.send`, no lee el correo) se
  conectan aparte, desde Conexiones.
- Tokens de Google **solo en el servidor**, cifrados con AES-256-GCM (`TOKEN_ENCRYPTION_KEY`).
  El navegador nunca los ve.
- Sesión: cookie `HttpOnly`, `SameSite=Lax`, `Secure` y prefijo `__Host-` con HTTPS; en la base se guarda
  solo el hash. 30 días, renovable con el uso.
- Solo entran las cuentas de `ALLOWED_EMAILS`; si está vacío, la primera cuenta queda como dueña.
- Toda petición que modifica algo debe venir del mismo origen (cabecera `Origin`), contra CSRF.
- Cabeceras: CSP (solo el propio origen; `wasm-unsafe-eval` para WordCraft), `X-Frame-Options`,
  `nosniff`, `Referrer-Policy`, HSTS en producción.
- Portadas: solo imágenes verificadas por su firma (PNG, JPEG, WebP, GIF, AVIF); SVG rechazado.
- Nada se comparte: no se tocan permisos de Drive; el correo manda el archivo adjunto.

## 6. Apariencia y perfil

- **Tema** claro, oscuro o «según el sistema», en Ajustes › Apariencia. Se guarda como preferencia de la
  cuenta (`ui.theme`) y en una cookie (`ws_theme`) para que la página ya salga con el tema correcto, sin
  parpadeo. El editor recibe el mismo tema en vivo (`wordcraft:theme`).
- **Perfil**: el círculo de arriba a la derecha muestra la foto (la propia, guardada como una portada
  más en el almacenamiento, o la de la cuenta de Google) o las iniciales. Al hacer clic se abre el panel
  del perfil: cambiar foto y nombre (el nombre firma los comentarios del editor), dónde se guardan los
  documentos, Ajustes y, en modo Drive, cerrar sesión.
- En **modo local** (documentos en la PC) la interfaz no menciona Google Drive: el estado dice
  «Guardado en esta PC» y al eliminar se avisa que no hay papelera.

## 7. Cuentas, sesiones y separación de datos

- **Identidad** (`session.ts`, tabla `identities`): proveedor + identificador estable (`google` +
  `sub`) → cuenta (`users`: id, correo, nombre, foto, fecha de creación, último inicio). Preparado para
  sumar otros proveedores sin cambiar las cuentas.
- **Quién entra**: `ALLOWED_EMAILS`, o la primera cuenta (dueña) si está vacío, u `OPEN_SIGNUP=1` para
  que cualquiera se registre (para cuando la app esté online).
- **Modo local**: sin Google configurado, la app se abre para el usuario de la PC (como antes). Con
  Google configurado pide «Continuar con Google» y la **primera cuenta se queda con los documentos que
  ya estaban** (la fila del usuario local pasa a ser esa cuenta). `LOGIN=off` mantiene el modo sin cuentas.
- **Sesiones**: cookie `HttpOnly` y `SameSite=Lax` (y `Secure` con HTTPS); en la base solo su hash.
  Perfil › Seguridad lista las sesiones (navegador y sistema, última actividad), cierra una, cierra las
  demás o cierra la actual. Una petición sin sesión recibe 401 y la página vuelve a «Continuar con
  Google» con la dirección a la que iba; al volver, los cambios que quedaron en el navegador se suben.
- **Aislamiento**: toda consulta de carpetas, documentos, portadas, versiones, preferencias y conexiones
  filtra por la cuenta de la sesión; un id de otra cuenta responde 404 (como si no existiera). Lo único
  de una cuenta que ve otra es su perfil público (abajo). Probado con dos cuentas en `tests/e2e/accounts.test.ts`.

## 8. Conexiones (servicios externos)

Ver `docs/CONEXIONES.md`. Un adaptador por servicio en `src/server/connections/` (Google Drive y
Gmail sobre `google/oauth.ts`; `discord.ts`, OAuth2; `steam.ts`, OpenID 2.0), una tabla `connections`
con el vínculo y los tokens cifrados, y `registry.ts`, que lista los servicios con su estado real.
Classroom y Outlook figuran como «próximamente».

## 9. Dónde se guarda cada documento (modo local)

- `documents.storage_choice`: `local` (esta PC, lo predeterminado), `both` (PC y Drive) o `drive`
  (solo Drive). La opción «Guardar todos los documentos también en Drive» (preferencia
  `storage.driveAll`) convierte `local` en `both`.
- `mirror.ts`: después de cada guardado de un documento `both`, copia el contenido a Drive (tras una
  pausa breve, para juntar varios autoguardados), en «Mi Espacio de Trabajo/<carpeta>/» con los mismos
  `appProperties` que usa el modo Drive. Reintentos con espera creciente; el estado de la copia
  (`drive_status`: al día, copiándose, error, conflicto) se ve en la tarjeta y en la barra del documento.
- Si la copia de Drive cambió fuera de la app, **no se pisa**: queda «conflicto» hasta que elijas
  reemplazarla (podés descargarla antes).
- `drive`: el contenido se lee y se guarda directo en Drive (con el mismo control de versiones); la copia
  de la PC se quita solo después de verificar que Drive tiene la última versión. Drive no se puede
  desconectar mientras haya documentos solo ahí.
- Desactivar Drive para un documento (o apagar «todos en Drive») deja de copiarlo; no borra nada en Drive.
  Eliminar el documento manda también su copia a la papelera de Drive.
- Portadas, orden y organización siguen en la PC (base y almacenamiento local).

## 10. Perfil, seguidores y expositor

- Perfil público (`people.ts`): nombre, foto, bio, fecha de alta, seguidores/seguidos, Steam y Discord
  si están conectados y visibles, y el **expositor**: hasta 4 documentos propios.
- Otra persona con sesión puede ver ese perfil, seguirlo y abrir los documentos del expositor **solo
  para leer**: el servidor entrega el contenido solo si el documento está en el expositor, y no hay
  ninguna ruta para guardarlo; en el navegador el editor lo abre protegido («Restringir edición › Solo
  lectura» de WordCraft con una contraseña al azar) y la app descarta cualquier guardado.
- El correo, las carpetas, los demás documentos y los tokens de una cuenta nunca forman parte del
  perfil público.
- En tu PC sin cuentas no hay otras personas: los contadores quedan en 0 hasta que la app se use con
  cuentas (y, más adelante, online).
