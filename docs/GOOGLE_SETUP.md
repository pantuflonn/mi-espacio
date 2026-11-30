# Configurar Google (inicio de sesión, Drive y Gmail)

Esto lo tenés que hacer vos, con tu cuenta de Google: la app no puede crear el proyecto por vos.
Lleva unos 10 minutos.

**En tu PC lo más simple**: Conexiones › Google Drive (o Gmail) › **Configurar**. Muestra estos mismos
pasos, la dirección de redirección para copiar y un formulario donde pegás el ID y el secreto; la app
los guarda en `.env.local` junto con `LOGIN=off` (sigue abriéndose sin iniciar sesión) y se reinicia
sola. Lo que sigue es el detalle, y lo necesario para un servidor publicado. Los nombres de los menús de Google Cloud cambian a veces; si algo no coincide,
buscá la opción equivalente.

Con el mismo cliente OAuth funcionan tres cosas, cada una con su propio permiso:

| Qué | Cuándo se pide | Permisos |
|---|---|---|
| **Continuar con Google** (iniciar sesión) | en la pantalla de entrada | `openid email profile`: quién sos. La app no guarda ningún token. |
| **Google Drive** | en Conexiones › Google Drive › Conectar | `drive.file` (solo los archivos que crea la app) |
| **Gmail** (opcional) | en Conexiones › Gmail › Conectar | `gmail.send` (enviar, no leer) |

**En tu PC (modo local)**: mientras Google no esté configurado, la app se abre directamente, sin
cuenta, como hasta ahora. Apenas pongas `GOOGLE_CLIENT_ID` y `GOOGLE_CLIENT_SECRET` en `.env.local` y
reinicies, pide «Continuar con Google»; **la primera cuenta que entra se queda con los documentos que
ya estaban en la PC**. Si querés usar Drive/Gmail pero seguir sin iniciar sesión, agregá `LOGIN=off`.

## 1. Proyecto y APIs

1. Entrá a <https://console.cloud.google.com/> y creá un proyecto (por ejemplo «Mi espacio»).
2. En **APIs y servicios › Biblioteca**, habilitá **Google Drive API**.
3. Si vas a usar el envío por correo, habilitá también **Gmail API**.

## 2. Pantalla de consentimiento (Google Auth Platform)

1. **Tipo de usuario: Externo** (con una cuenta @gmail.com es la única opción).
2. Nombre de la app, tu correo de soporte y de contacto.
3. **Permisos (scopes)**: agregá
   - `.../auth/userinfo.email`, `.../auth/userinfo.profile`, `openid`
   - `.../auth/drive.file` (no sensible: solo archivos que crea la app)
   - opcional: `.../auth/gmail.send` (sensible: enviar correos)
4. **Estado de publicación**. Importante:
   - En **Prueba** (Testing) solo entran los «usuarios de prueba» que agregues (agregate vos), y Google
     **vence los tokens de renovación a los 7 días**: tendrías que volver a iniciar sesión cada semana.
   - En **Producción** los tokens no vencen así. Como `drive.file` es un permiso no sensible, publicar es
     simple. Si agregás `gmail.send` (sensible) sin verificar la app, Google muestra una pantalla de
     «app no verificada» que podés aceptar vos mismo («Configuración avanzada › Ir a …»); para uso
     personal alcanza.

## 3. Cliente OAuth

1. **Clientes › Crear cliente › Aplicación web**.
2. **URI de redirección autorizados**: exactamente
   `<APP_URL>/api/auth/google/callback`, por ejemplo
   - `http://localhost:3000/api/auth/google/callback` (en tu computadora)
   - `https://mi-espacio.tudominio.com/api/auth/google/callback` (publicada)
3. Copiá el **ID de cliente** y el **secreto** a `.env.local` (en tu PC) o `.env` (servidor):

```env
# En tu PC, agregar a lo que ya tiene .env.local:
GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxxxxx
ALLOWED_EMAILS=tu.correo@gmail.com

# En un servidor publicado (modo Drive), además:
APP_URL=https://mi-espacio.tudominio.com
STORAGE_MODE=drive
TOKEN_ENCRYPTION_KEY=<salida de npm run genkey>
```

En modo local, si no ponés `TOKEN_ENCRYPTION_KEY`, la app crea una clave propia para tu PC en
`data/secret.key` (cifra los permisos de Drive, Gmail y Discord). Para que otras personas puedan
crear su cuenta, agregá sus correos a `ALLOWED_EMAILS` (o `OPEN_SIGNUP=1` para cualquiera).

`.env` contiene secretos: no lo subas a ningún repositorio (ya está en `.gitignore`).

## 4. Primer inicio de sesión

Reiniciá la app, abrí `APP_URL` y tocá «Continuar con Google». Google te muestra solo nombre, correo
y foto. En modo Drive (servidor publicado), justo después la app pide aparte el permiso de Google
Drive, porque ahí se guardan los documentos; **dejá marcada la casilla de Drive** (si la desmarcás, te
lo explica). La app crea en tu Drive la carpeta «Mi Espacio de Trabajo» (se cambia con
`DRIVE_ROOT_FOLDER_NAME`).

## 5. Drive y Gmail desde Conexiones

En la app: **Conexiones**. Cada servicio se conecta y se desconecta por separado:
- **Google Drive** (en tu PC): guarda copias de tus documentos en tu Drive. Elegís por documento
  (menú ⋯ › «Dónde se guarda…»: esta PC, Drive o ambos) o activás «Guardar todos los documentos
  también en Drive».
- **Gmail**: «Enviar por correo» desde la barra del documento.
- **Revocar todos los permisos de Google** (al pie de Conexiones) se los retira a la app en tu cuenta
  de Google; iniciar sesión sigue funcionando. Google también los lista en
  <https://myaccount.google.com/permissions>.

## Qué puede ver la app de tu cuenta

- Tu nombre, correo y foto (al iniciar sesión). Nunca tu contraseña: la verifica Google.
- En Drive, **solo** lo que la propia app creó (la carpeta de trabajo y su contenido). No puede listar ni
  abrir el resto de tu Drive. Por eso, un archivo que pongas en esa carpeta desde la web de Drive no
  aparece en la app: subilo desde la app («Subir archivo»).
- Con Gmail conectado: enviar correos. No puede leerlos.
