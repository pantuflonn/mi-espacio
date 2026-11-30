# Conexiones

El apartado **Conexiones** reúne los servicios externos vinculados a la cuenta. Cada uno tiene su
propio adaptador en `src/server/connections/` (su inicio de sesión, sus permisos y las llamadas a su
API viven ahí, separados del editor y de las carpetas) y se registra en `registry.ts`.

| Servicio | Estado | Qué hace | Qué hace falta |
|---|---|---|---|
| Google Drive | **funciona** | Copias de tus documentos en tu Drive (en tu PC); en un servidor publicado, el almacenamiento | Configurar Google (`docs/GOOGLE_SETUP.md`) |
| Gmail | **funciona** | Enviar un documento por correo | Configurar Google |
| Discord | **funciona** | Mostrar tu usuario de Discord en tu perfil | Una aplicación de Discord (abajo) |
| Steam | **funciona** | Mostrar tu perfil de Steam en tu perfil | Nada (la clave de la Web API es opcional) |
| Google Classroom | próximamente | — | No implementado (a pedido) |
| Outlook | próximamente | — | No implementado todavía |

«Próximamente» nunca aparece como conectado ni tiene botón para conectar.

**En tu PC, sin tocar archivos**: en Conexiones, las tarjetas que dicen «Falta configurar» tienen
un botón **Configurar** con los pasos para crear las claves con tu cuenta (Google Cloud o Discord
Developer Portal) y un formulario para pegarlas. La app las guarda en `.env.local` y se reinicia sola.
Para Google también escribe `LOGIN=off`: Drive y Gmail se conectan, pero la app sigue abriéndose
directo, sin pedir «Continuar con Google». Solo funciona en modo local y desde la misma PC; un
servidor publicado se configura en su `.env`, como se explica abajo.

## Seguridad

- La app **nunca recibe contraseñas**: cada servicio muestra su propia pantalla de inicio de sesión.
- Los tokens (Google, Discord) se guardan **cifrados** (AES-256-GCM) en la base del servidor y nunca
  llegan al navegador: la página solo ve el nombre de la cuenta y el estado.
- Cada pedido de conexión lleva un `state` de un solo uso, ligado a tu cuenta, que vence a los 10
  minutos: nadie puede terminar una conexión empezada por otro.
- **Desconectar** borra el vínculo y, en Discord, le pide a Discord que revoque el token. En Google,
  «Revocar todos los permisos de Google» retira el acceso de la app en tu cuenta de Google.
- Una cuenta de Discord o de Steam solo puede estar vinculada a una cuenta de Mi espacio.
- Si un servicio retira el permiso (lo revocaste desde su página, venció), la conexión queda en
  «Hay que volver a conectar», con el motivo.

## Discord: crear la aplicación (5 minutos)

1. Entrá a <https://discord.com/developers/applications> con tu cuenta de Discord › **New Application**
   (por ejemplo «Mi espacio»).
2. En **OAuth2**:
   - copiá el **Client ID** y, con **Reset Secret**, el **Client Secret**;
   - en **Redirects** agregá exactamente `<APP_URL>/api/connections/discord/callback`, por ejemplo
     `http://localhost:3000/api/connections/discord/callback`.
3. Agregá a `.env.local` (en tu PC) y reiniciá la app:

```env
DISCORD_CLIENT_ID=123456789012345678
DISCORD_CLIENT_SECRET=xxxxxxxxxxxxxxxxxxxxxxxx
```

El permiso que se pide es solo `identify` (tu id, nombre y avatar): la app no ve tu correo, tus
servidores ni tus mensajes. Discord no permite redirecciones `http://` en aplicaciones publicadas;
cuando la app esté online va con `https://`.

## Steam

Usa «Iniciar sesión a través de Steam» (OpenID 2.0, el método oficial de Steam para sitios web):
Steam confirma tu SteamID y la app lo verifica directamente con Steam. No hay token ni nada para
revocar después. El nombre y el avatar se leen de tu **perfil público**; si tu perfil de Steam es
privado, se muestra el SteamID.

Opcional: con una clave de la Steam Web API (<https://steamcommunity.com/dev/apikey>; Steam la da a
cuentas que no sean «limitadas»), los datos se leen por la API oficial:

```env
STEAM_WEB_API_KEY=XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX
```

## Mostrar en el perfil

Steam y Discord conectados aparecen en tu perfil, debajo de tu foto, con un enlace a su perfil.
Cada uno tiene «Mostrar en mi perfil» en su tarjeta de Conexiones para ocultarlo sin desconectarlo.

## Agregar un servicio

1. Un adaptador en `src/server/connections/<servicio>.ts` con `status`, `startUrl`, `callback`,
   `disconnect` (y `refresh` si corresponde), usando `store.ts` para guardar el vínculo y los tokens
   cifrados.
2. Una entrada en `listConnections` y en los `switch` de `registry.ts`.
3. Mientras no funcione, dejarlo con `soon(...)`.
