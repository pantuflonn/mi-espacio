# Pruebas (Etapa 5)

Todo lo de abajo se ejecutó contra el código de este repositorio, con la app compilada en modo
producción (`next build && next start`), WordCraft 0.16.0 con el parche (guardado automático, tema,
diccionarios en español) integrado **sin iframe** (Page Host Mode), y Chrome sin interfaz (WebGL por
software). Última ejecución completa: 9-nov-2026. Ninguna función de la app es simulada; lo único simulado son
**Google, Discord y Steam** en las pruebas automáticas (ver abajo; `tests/fake-services/` imita Discord
OAuth2 y Steam OpenID 2.0 con sus formatos documentados).

## Cómo se prueba Google sin una cuenta real

`tests/fake-google/drive-server.ts` imita las partes de la API de Drive v3, el endpoint de tokens, el
de perfil y el envío de Gmail que la app usa, siguiendo el formato documentado de Google (subidas
multipart/related y reanudables, sintaxis de búsqueda `q`, `appProperties`, revisiones). Responde 400 a
cualquier petición que no siga ese formato, así una petición mal armada por la app hace fallar la prueba.
Es solo para pruebas: la app de verdad habla con `googleapis.com`. **La conexión con una cuenta real de
Google no se pudo probar acá** (requiere tus credenciales); hacela siguiendo `GOOGLE_SETUP.md`.

## Resultados

| Suite | Modo | Resultado |
|---|---|---|
| `tests/unit` (19) | Drive contra la API simulada; cuentas en modo local | 19/19 |
| `tests/e2e/api.test.ts` (9) | local y Drive | 8/8 (+1 de Gmail que solo aplica a Drive) y 9/9 |
| `tests/e2e/login.test.ts` (5) | Drive | 5/5 |
| `tests/e2e/editor.test.ts` (13) | local y Drive, sin iframe | 13/13 y 13/13 |
| `tests/e2e/editor.test.ts` (13) | local con `WORDCRAFT_EMBED=iframe` (modo anterior) | 13/13 (la de «sin iframe» no aplica en ese modo) |
| `tests/e2e/ui.test.ts` (4) | local | 4/4 |
| `ui.test.ts` + `editor.test.ts` en la PC de uso real (Windows, Edge, GPU real), contra una instancia temporal con datos de prueba | local, sin iframe | 4/4 y 13/13 |
| `tests/e2e/accounts.test.ts` (11) | local con cuentas (Google, Discord y Steam simulados) | 11/11 |
| `tests/e2e/profile-ui.test.ts` (7) | local con cuentas, en el navegador | 7/7 |
| `accounts` + `profile-ui` + `ui` + `editor` en la PC de uso real (Windows, Edge, GPU real), 9-nov, contra instancias temporales | local con y sin cuentas | 11/11, 7/7, 4/4 y 13/13 |

### Qué cubren

**Editor con documentos reales** (`tests/fixtures/make_fixtures.py` genera un DOCX con títulos, negrita,
cursiva, color, acentos, una tabla, una lista y una imagen; un ODT; un RTF; un TXT):
- abre el DOCX, se escribe en él, se guarda solo tras la pausa y el archivo en el almacenamiento conserva
  el texto original, la tabla, la imagen y los estilos de título, más lo escrito;
- ODT, RTF y TXT se abren, se editan y se guardan en su propio formato;
- **sin conexión**: el estado lo indica, nada llega al servidor, se cierra la pestaña, vuelve la conexión
  y al entrar de nuevo el cambio se sube solo;
- **conflicto**: otro dispositivo guarda mientras el documento está abierto; al guardar, la versión ajena
  queda intacta, el trabajo se guarda como «copia en conflicto» y el editor sigue en la copia;
- ir a la carpeta y volver al documento no recarga el editor (sigue el mismo, se puede seguir escribiendo);
- exportar a PDF desde WordCraft (búsqueda de comandos › PDF) deja un PDF real en la carpeta (se verificó
  el texto extraído) sin cambiar el documento;
- los PDF se muestran en el visor, no en el editor;
- «Guardar en la PC» justo después de escribir descarga el archivo con lo último escrito;
- una sola acción después de guardar (Ctrl+B, un Supr) también se guarda sola;
- si un guardado deja el documento vacío, la versión anterior queda conservada en el historial;
- **sin iframe**: WordCraft corre en el canvas de la página; un segundo documento reemplaza al primero
  en el mismo editor (un solo arranque) y cada uno guarda solo su texto;
- **acentos y ñ** escritos por la vía de IME / teclas muertas / dictado llegan en orden
  («¿Vos tenés razón? Mañana sí, señor.») y los diccionarios en español se cargan;
- **tema**: elegir «Oscuro» en Ajustes oscurece también el editor abierto, sin reiniciarlo.

**Cuentas, perfil y conexiones** (`accounts.test.ts`, `profile-ui.test.ts`, `unit/accounts.test.ts`):
- sin sesión la API responde 401 y las páginas llevan a «Continuar con Google»; iniciar sesión pide solo
  `openid email profile`; cuentas no autorizadas, correos no verificados, ID tokens de otro inicio
  (nonce) y `state` repetidos se rechazan;
- la primera cuenta se queda con los documentos que ya estaban en la PC; las demás empiezan vacías;
- **dos cuentas**: ninguna ve, lee, cambia, borra, mueve ni busca carpetas o documentos de la otra (404),
  ni sus conexiones ni sus sesiones;
- perfil: bio, seguir/dejar de seguir, listas, el correo nunca aparece en el perfil público;
- expositor: hasta 4 documentos propios; otra persona los lee (el mismo contenido), pero no puede
  guardarlos ni llegar a documentos que no están en el expositor; en el navegador el editor lo abre
  protegido: lo que se escribe no entra y no se guarda nada; después, los documentos propios se vuelven
  a abrir editables en el mismo editor;
- sesiones: lista, cerrar las demás, cerrar sesión;
- Conexiones: estados reales, «Próximamente» sin botón; Discord (OAuth2, una cuenta por usuario,
  revocación al desconectar); Steam (OpenID verificado con Steam; respuestas falsificadas o repetidas
  rechazadas);
- Drive: se conecta aparte; PC y Drive (copia tras cada guardado), solo Drive (lee y guarda en Drive),
  vuelta a la PC, «guardar todos en Drive», y una copia cambiada fuera de la app no se pisa hasta
  confirmarlo.

**Interfaz** (`ui.test.ts`): el menú de la tarjeta pegada a la barra lateral se abre entero y por encima;
el tema oscuro se aplica al instante y sigue después de recargar; el perfil (círculo) abre el panel y
permite cambiar nombre y foto; en modo local no aparece «Google Drive» al guardar ni al eliminar.

Ortografía, revisada a ojo en el editor con «Vos tenés razón y hablás muy bien. Esto tiene un herror…
dijo que que sí»: subraya «herror» (ortografía) y «que que» (palabra repetida); acepta las formas de
voseo con el diccionario de Argentina.

**API y almacenamiento**: crear/renombrar/ordenar/eliminar carpetas; documento nuevo (.docx válido);
guardado con versiones; rechazo de un guardado basado en una versión vieja (409); copia en conflicto;
exportación que reemplaza la anterior del mismo nombre; historial y restauración; subida de formatos,
rechazo de formatos no admitidos y archivos vacíos; renombrar conservando la extensión; mover entre
carpetas; Recientes como referencias; búsqueda por nombre y por contenido (Drive); portadas (imagen
válida aceptada, archivo falso y SVG rechazados, caché con ETag, la portada no cambia el contenido);
sesiones de edición (aviso, toma de control); peticiones de otro origen rechazadas; sin sesión → 401;
envío por Gmail con adjunto y encabezados codificados.

**Drive**: estructura de carpetas y `appProperties`; archivos guardados sin convertir; **reconstrucción de
la base perdida desde Drive** (mismos ids, nombres, orden y portadas, sin duplicar la carpeta raíz);
detección de cambios hechos en Drive (renombre, papelera, contenido modificado → no se pisa); reintentos
ante errores 503; renovación del token ante un 401; cuenta revocada → pedir reconexión; subida reanudable
para archivos de más de 5 MB.

**Seguridad**: tokens cifrados (y detección de manipulación); PKCE; `state` de un solo uso y con
vencimiento; redirecciones solo dentro del sitio; sesiones guardadas como hash, con vencimiento; solo la
cuenta dueña puede entrar; inicio de sesión sin permiso de Drive rechazado con explicación; encabezados de
correo sin inyección.

## Correr las pruebas

```bash
npm test
# servidor en modo local:
STORAGE_MODE=local ALLOW_LOCAL_MODE=1 npm start &
BASE_URL=http://localhost:3000 node --import tsx --test tests/e2e/api.test.ts
BASE_URL=http://localhost:3000 CHROME_PATH=/ruta/a/chrome node --import tsx --test --test-concurrency=1 tests/e2e/editor.test.ts
BASE_URL=http://localhost:3000 CHROME_PATH=/ruta/a/chrome node --import tsx --test tests/e2e/ui.test.ts
# cuentas, perfil y conexiones (Google, Discord y Steam simulados, datos nuevos cada vez):
npm run build && bash tests/start-accounts-env.sh
BASE_URL=http://localhost:3400 node --import tsx --test tests/e2e/accounts.test.ts
bash tests/start-accounts-env.sh   # de nuevo, datos limpios
BASE_URL=http://localhost:3400 CHROME_PATH=/ruta/a/chrome node --import tsx --test --test-concurrency=1 tests/e2e/profile-ui.test.ts
```

Para el modo Drive contra la API simulada: `node --import tsx tests/fake-google/drive-server.ts`, sembrar
la base con `tests/fake-google/seed.ts` (imprime la cookie de sesión) y arrancar la app con
`GOOGLE_API_BASE`, `GMAIL_API_BASE`, `GOOGLE_OAUTH_TOKEN_URL` y `GOOGLE_USERINFO_URL` apuntando a ella;
luego las mismas pruebas con `SESSION_TOKEN=<cookie>` y `EXPECT_MODE=drive`.
