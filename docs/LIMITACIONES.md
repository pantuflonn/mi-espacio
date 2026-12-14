# Limitaciones conocidas

Lo que se encontró al integrar y probar WordCraft v0.16.0 (alpha) y Google Drive, con lo que propongo
para cada caso. No se reemplazó el editor en ningún caso.

## Del editor (WordCraft)

| Limitación | Qué hace hoy la app | Propuesta |
|---|---|---|
| **No abre PDF** para editar (solo exporta). | Los PDF se guardan, se ven en el visor del navegador, se descargan y se mandan por correo. | Mantener así. Si hace falta editar PDF, evaluar más adelante PdfCraft (del mismo equipo) como segundo editor. |
| **No guarda solo en la versión web oficial.** | Parche propio (`wordcraft/`), compilado y probado; con él, el interruptor «Autoguardado» de WordCraft aparece encendido. Con la build oficial, la app lo detecta y pide Ctrl+S. | Proponer el parche a WordCraft (es una función genérica del modo host). |
| TXT, Markdown y HTML **no conservan formato** al guardar. | Aviso en la barra del documento; «Guardar como… .docx» crea un DOCX nuevo en la carpeta. | Usar DOCX/ODT para documentos con formato. |
| Con TXT/MD, WordCraft considera el documento «sin guardar» aun después de guardarlo. | La app toma la entrega del archivo como guardado; el indicador puede mostrar «Guardado» unos 3 s antes de que se guarden las últimas teclas. | Menor; se resolvería con un mensaje extra en el parche. |
| **Ortografía**: resuelto para español. La build trae los diccionarios de LibreOffice (es-ES, es-AR/Latinoamérica/Uruguay, es-MX) y marca las palabras mal escritas. Los **Language packs** de WordCraft no funcionan en el navegador (no puede descargarlos), así que otros idiomas solo tienen lo que viene adentro (inglés, alemán, italiano, polaco, portugués, ruso). | Los documentos nuevos se crean en español (es-AR). Documentos de otros orígenes pueden venir marcados en otro idioma (Revisar › Idioma para cambiarlo). | — |
| **Gramática en español básica**: WordCraft revisa palabras repetidas, espacios mal puestos y los signos de apertura (`¿`, `¡`). No revisa concordancia, tildes diacríticas ni comas como Word. La **separación en sílabas** usa el patrón genérico (inglés). | — | Esperar nuevas versiones de WordCraft. |
| **Autocorrección**: la lista de reemplazos incorporada (errores típicos que corrige solo) está en inglés. Sí funcionan en español: mayúscula al empezar oración, símbolos como (c) → ©, fracciones y las entradas que agregues vos (Archivo › Opciones › Revisión › Opciones de autocorrección). | — | Agregar tus correcciones frecuentes a la lista propia. |
| **Fuentes de Word** (Calibri, Cambria…) no están: usa sustitutas y avisa «fonts not installed». La paginación puede diferir de Word. | — | WordCraft permite agregar fuentes (archivos .ttf/.otf/.woff que tengas licencia de usar) arrastrándolas al editor. |
| Interfaz dibujada en canvas (egui): pesa ~22 MB comprimida, tarda en la primera carga, necesita WebGPU o WebGL2, lectores de pantalla limitados, poco cómoda en celular. | Mensaje de carga y de error si el navegador no puede; el resto de la app sí se usa bien en el celular. | Usar en computadora. |
| Botones propios de WordCraft que no aplican dentro de la app: «Compartir», «Discord». Su «Guardar como» y sus exportaciones guardan en la carpeta y también descargan a tu PC. | Se documenta. Quitarlos implica modificar su interfaz (`ui-egui`). | Si molestan, un parche que los oculte en modo host. |
| **Modo sin iframe (Page Host Mode)**: el editor queda cargado en la pestaña mientras esté abierta (ocupa memoria aunque estés en el Home). Si falla al arrancar, hay que recargar la página para reintentar. | Volver a un documento es instantáneo. | Si preferís el modo anterior, `WORDCRAFT_EMBED=iframe` en `.env.local`. |
| El historial de deshacer no se conserva al cerrar el documento. | Al volver al Home **sin cerrar**, el documento sigue abierto y conserva todo. | — |
| Gráficos y SmartArt: según sus autores, todavía no se conservan siempre en ida y vuelta. | Las pruebas con tablas, imágenes, listas, títulos, colores y acentos pasaron. | Probar con tus documentos reales antes de usarla como editor único; el historial de Drive permite volver atrás. |

## De las cuentas, el perfil y las conexiones

| Limitación | Detalle |
|---|---|
| **Iniciar sesión con Google necesita configurar Google** | Hasta que crees el cliente OAuth (`docs/GOOGLE_SETUP.md`), la app sigue entrando sin cuenta en tu PC; Drive y Gmail tampoco se pueden conectar. Todo está programado y probado contra un Google simulado; **con una cuenta real de Google no se pudo probar acá** (requiere tus credenciales). |
| Seguidores y otras personas | Funcionan entre las cuentas de una misma instalación. En tu PC no hay otras personas, así que los contadores quedan en 0 hasta que la app se use con varias cuentas (online, más adelante). |
| Expositor | Otros lo leen en el editor protegido (mismo aspecto que el editor; el aspecto propio para leer queda para después). En la vista de solo lectura el interruptor «Autoguardado» de WordCraft se sigue viendo encendido, aunque no se guarda nada. |
| Discord | Necesita que crees una aplicación en el Discord Developer Portal (`docs/CONEXIONES.md`). Probado contra un Discord simulado, no contra el real. |
| Steam | No necesita configuración. Sin clave de la Web API, el nombre y el avatar salen del perfil público (con perfil privado se ve el SteamID). Probado contra un Steam simulado, no contra el real. |
| Outlook y Google Classroom | Aparecen como «Próximamente»: no están implementados. |
| Copias en Drive | La organización (carpetas, orden) y las portadas quedan en la PC; Drive tiene el contenido de los documentos en carpetas con el mismo nombre. El historial de versiones de un documento que pasa a «solo Drive» empieza de nuevo en Drive. |

## De Google Drive

| Limitación | Detalle |
|---|---|
| Permiso `drive.file` | La app solo ve lo que ella creó. Un archivo puesto en la carpeta desde la web de Drive no aparece: subilo desde la app. (Es el precio de no pedir acceso a todo tu Drive.) |
| Historial | Drive borra las versiones intermedias de archivos que no son de Google Docs después de 30 días; la app marca para conservar la versión anterior a cada sesión de edición. |
| Modo «Prueba» del proyecto de Google | Los tokens vencen cada 7 días. El proyecto de Miiseik ya está en producción (desde el 2-dic-2026); esto vale solo para un proyecto propio nuevo (ver `GOOGLE_SETUP.md`). |
| Búsqueda dentro del contenido | La hace Drive; puede tardar unos minutos en indexar un archivo recién guardado. |

## De la aplicación

| Limitación | Detalle |
|---|---|
| Edición simultánea | No es colaboración en tiempo real: si el mismo documento se edita en dos lugares, la app avisa y, si los dos guardan, la segunda versión queda como «copia en conflicto». Nada se pierde. |
| Sin conexión | Se puede seguir escribiendo en un documento ya abierto (los cambios quedan en el navegador y se suben al volver), pero no abrir documentos nuevos. |
| Servidor en tu PC | En modo local la app funciona mientras la PC esté prendida (arranca sola con Windows si instalaste los accesos). Desde el celular u otra PC no se llega: para eso hay que publicarla (ver `deploy/`). |
| Un solo servidor | La base SQLite y el control de guardado asumen una sola instancia del servidor (lo normal para uso personal). No sirve tal cual en plataformas sin disco persistente (por ejemplo, funciones serverless). |
| Adjuntos de Gmail | Hasta ~17 MB por documento (límite de 25 MB de Gmail con la codificación). |
| Identidad visual | La actual se mantiene; ahora con tema claro u oscuro. |
