# Favoritos y modo lectura

## Qué es

- **Favoritos** (en el Perfil): hasta 4 documentos que elegís mostrar, cada uno con su portada. La
  portada abre el documento en **modo lectura**. Elegir o quitar un favorito no toca tu biblioteca;
  nada aparece si no lo elegiste. Lo que se lee es el archivo original (no hay copias).
- **Modo lectura** (`/perfil/<persona>/leer/<documento>`): la hoja sola (sin cinta, pestañas,
  barras ni reglas; con márgenes, páginas, encabezados y pies, imágenes y tablas como en el archivo)
  y, al costado, los comentarios. Nada desde ahí puede cambiar ni guardar el documento. Su dueño lo
  edita como siempre desde la biblioteca (o con «Editar mi documento»).

## Dos WordCraft separados

| | Editor | Lector |
|---|---|---|
| Versión | 0.19.1 con el parche propio (`wordcraft/patches`) | 0.19.1 oficial, sin modificar |
| Dónde | `public/wordcraft` | `public/wordcraft-lector` |
| Cómo se instala | `npm run wordcraft:build` (necesita Rust) | `npm run wordcraft:lector` (solo Node; verifica el SHA-256) |
| Cómo se integra | en la página (Page Host Mode), uno por visita | en un `<iframe>` propio, que se descarga al salir |
| Cómo habla con la app | eventos `wordcraft:*` (y los del parche) | eventos `wordcraft:*` + `window.wordcraft` (`execute`, `request`) |

Actualizar uno nunca rompe el otro. El lector necesita `window.wordcraft` (desde 0.18). Para
actualizarlo: `npm run wordcraft:lector -- <versión> <sha256>` y reiniciar la app (el supervisor
recompila solo cuando cambia `public/`).

## Cómo se protege (bloqueo real, no solo visual)

1. **El motor**: el lector abre el documento con «Restringir edición › Solo comentarios»
   (`review.restrict {mode: "comments"}`) y una contraseña al azar que nadie conoce. WordCraft
   rechaza escribir, borrar, dar formato, insertar, quitar la protección y cambiar el nombre del
   autor (probado: `text.insert`, `format.bold`, `review.restrict {stop}`, `file.setAuthor`).
2. **La página**: cualquier archivo que WordCraft entregue (Ctrl+S, exportar) se descarta. No hay
   menú del botón derecho ni mini barra de formato. Modo Concentración: sin cinta ni barras.
3. **El servidor**: desde la lectura solo hay rutas de lectura (`GET …/showcase/<doc>/content`),
   que sirven solo documentos que su dueño puso en Favoritos (404 para el resto). No existe ninguna
   ruta para escribir el documento desde ahí.

## Comentarios: un solo sistema

- Se guardan en la base de la app (`favorite_comments`), **nunca dentro del .docx**: comentar no
  cambia el archivo ni choca con las ediciones del dueño.
- Cada comentario tiene autor (lo pone el servidor según la sesión, no la página), fecha, respuestas
  (un nivel) y, si se escribió sobre una selección, su **fragmento**: las posiciones del motor
  (`story`, `path`, `off`) y el texto que cubría.
- En la lectura, los comentarios se cargan en la copia en memoria de WordCraft como comentarios
  suyos, así la hoja **marca los fragmentos**; un clic en la cita del panel lleva a ese lugar. Si el
  dueño cambió el texto, se busca la cita otra vez; si ya no está, el panel lo dice.
- Los comentarios que el dueño haya escrito en el editor (dentro del .docx) son notas de trabajo: en
  la lectura se quitan de la copia en memoria y no se muestran.
- Si alguien usa el comando propio de WordCraft (Ctrl+Alt+M), ese comentario se quita y el panel
  toma el mismo fragmento: hay un solo lugar donde se escriben.
- Permisos: cualquiera con sesión puede leer y comentar un documento mientras esté en Favoritos de
  su dueño; lo borra quien lo escribió o el dueño. Si el documento sale de Favoritos, sus
  comentarios dejan de verse (no se borran: vuelven si lo volvés a agregar).

API: `GET|POST /api/favorites/<dueño>/<documento>/comments`, `DELETE /api/favorites/comments/<id>`.

## Archivos

- `src/client/reader/wordcraftReader.ts`: el lector (iframe, protección, comentarios en la hoja).
- `src/client/reader/ReaderView.tsx`, `CommentsPanel.tsx`: la vista de lectura y el panel.
- `src/client/components/Favorites.tsx`: la sección del perfil y el selector.
- `src/server/favorite-comments.ts` y `src/server/people.ts`: comentarios, permisos y Favoritos.
- `scripts/install-reader.mjs`: instala o actualiza el lector.

## Límites conocidos

- La primera vez el lector tarda unos segundos en cargar (descarga ~22 MB comprimidos); después
  queda en la caché del navegador.
- El lector oficial no trae diccionarios en español: por eso la corrección ortográfica está apagada
  en la lectura (no hace falta para leer).
- En modo Concentración WordCraft deja un pequeño «⋯» arriba que abre la cinta: está tapado, y aun
  abierta, todo está bloqueado por la protección.
- Las preferencias de WordCraft se guardan en el navegador y las comparten editor y lector: la
  lectura las deja como estaban al salir.
