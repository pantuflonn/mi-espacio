# Mi espacio

**Español** · [English](README.en.md)

Mi espacio es una app personal para escribir y guardar apuntes, como un Word propio. Tiene carpetas
con portada, documentos con portada y un procesador de textos completo,
[WordCraft](https://github.com/storytold/wordcraft), dentro de la misma página. Corre en tu
computadora y la usás desde el navegador. Los documentos quedan en tu PC y, si querés, también en tu
Google Drive.

> Repositorio privado · © 2026 pantuflonn · Todos los derechos reservados (ver [Licencia](#licencia)).

---

## Índice

1. [Qué hace](#qué-hace)
2. [Requisitos](#requisitos)
3. [Instalación paso a paso](#instalación-paso-a-paso)
4. [Uso diario](#uso-diario)
5. [Para que el editor ande bien](#para-que-el-editor-ande-bien)
6. [Opcional: Google Drive, cuentas y conexiones](#opcional-google-drive-cuentas-y-conexiones)
7. [Actualizar](#actualizar)
8. [Problemas comunes](#problemas-comunes)
9. [Desarrollo y pruebas](#desarrollo-y-pruebas)
10. [Estructura del proyecto](#estructura-del-proyecto)
11. [Licencia](#licencia)

---

## Qué hace

- **Inicio:** tus carpetas en una fila, cada una con su portada (crear, renombrar, cambiar la portada,
  ordenar arrastrando o por nombre o fecha) y **Recientes**, que muestra los últimos documentos abiertos.
- **Carpeta:** los documentos con su portada. Podés crear un documento (.docx), subir archivos (también
  arrastrándolos), renombrar, mover, descargar, ver el historial de versiones, enviar por correo y eliminar.
- **Editor (WordCraft 0.19.1):** abre DOCX, DOC, ODT, RTF, TXT, Markdown, HTML y LaTeX, y exporta a
  PDF. Guarda solo unos 2 segundos después de que dejás de escribir. Trae la ortografía en español
  (España, Argentina/Latinoamérica y México) y toma las fuentes instaladas en tu PC (Calibri, Arial,
  Aptos…).
- **Guardado seguro:** si se corta la conexión o cerrás la pestaña, los cambios esperan en el navegador
  y se guardan después. Nunca pisa una versión más nueva: en ese caso guarda una copia.
- **Perfil, Favoritos y modo lectura:** foto, nombre, bio y tus cuentas de Discord y Steam. Hasta 4
  documentos favoritos que otras personas leen sin poder modificarlos y pueden comentar.
- **Ajustes:** tema claro, oscuro o el del sistema (el editor también lo toma), barra lateral fija o que
  se oculta sola, dónde se guarda cada documento, sesiones y servicios conectados.
- **Conexiones (opcionales):** Google Drive, Gmail, Discord y Steam.

## Requisitos

| Qué | Detalle |
|---|---|
| Sistema | Windows 10/11 (probado), macOS o Linux |
| [Node.js](https://nodejs.org) | **22.13 o más nuevo** (alcanza con la versión LTS). Trae `npm`. |
| Navegador | Chrome, Edge o Brave actualizados, con la **aceleración por hardware prendida** (ver [más abajo](#para-que-el-editor-ande-bien)) |
| Cuenta de GitHub con acceso a este repositorio | Para bajar el código y el editor mientras el repositorio sea privado |
| Espacio | Unos 550 MB (las dependencias y los dos WordCraft) |

No hace falta Rust, Visual Studio, bases de datos ni Google: la base de datos es el SQLite que trae Node.

## Instalación paso a paso

Los comandos de esta guía son para **PowerShell** en Windows (en macOS y Linux, en la Terminal, son
los mismos salvo donde se aclara).

### 1. Instalar Node.js

1. Descargá la versión **LTS** desde <https://nodejs.org> e instalala con las opciones de siempre.
2. Abrí una PowerShell **nueva** y comprobá la versión:

   ```powershell
   node -v
   ```

   Tiene que decir `v22.13.0` o un número mayor.

### 2. Descargar el código

Elegí una de las dos formas:

- **Sin Git (lo más fácil):** en la página del repositorio, con tu sesión de GitHub iniciada, tocá
  **Code → Download ZIP** y descomprimilo donde quieras tener la app, por ejemplo en
  `C:\Mi espacio`.
- **Con Git:**

  ```powershell
  git clone https://github.com/pantuflonn/mi-espacio.git "C:\Mi espacio"
  ```

### 3. Abrir una terminal en la carpeta

En el Explorador de archivos, abrí la carpeta de la app y, en una parte vacía, hacé
**clic derecho → Abrir en Terminal**. También podés abrir PowerShell e ir a la carpeta:

```powershell
cd "C:\Mi espacio"
```

Todos los comandos que siguen se escriben en esa terminal.

### 4. Instalar las dependencias

```powershell
npm install
```

Tarda uno o dos minutos y crea la carpeta `node_modules`. Los avisos que empiezan con `npm warn` no son
errores: se pueden ignorar.

> Si PowerShell dice que *la ejecución de scripts está deshabilitada en este sistema*, mirá
> [Problemas comunes](#problemas-comunes).

### 5. Instalar el editor y el lector

La app usa dos copias de WordCraft:

- **El editor**, donde escribís. Es una versión compilada para esta app, con el guardado automático,
  el tema en vivo y la ortografía en español. Se publica en los **Releases** de este repositorio.
- **El lector**, para leer los Favoritos de otras personas. Es la versión oficial de WordCraft y se
  descarga sola.

Pasos:

1. Entrá a la versión [**editor-0.19.1**](https://github.com/pantuflonn/mi-espacio/releases/tag/editor-0.19.1)
   de los Releases (con tu sesión de GitHub iniciada) y descargá **`wordcraft-editor-0.19.1.zip`**
   (unos 24 MB). **No lo descomprimas:** dejalo en **Descargas** o en la carpeta de la app.
2. Instalá los dos:

   ```powershell
   npm run preparar
   ```

   El comando busca el zip, comprueba que sea exactamente el publicado (SHA-256) y lo instala en
   `public/wordcraft`. Después baja el lector oficial a `public/wordcraft-lector`.

<details>
<summary>Otras formas de conseguir el editor</summary>

- **Zip en otra carpeta:** `node scripts/install-editor.mjs --zip "D:\ruta\wordcraft-editor-0.19.1.zip"`.
- **Que lo baje solo:** si el repositorio pasa a ser público, `npm run preparar` lo descarga sin el
  paso 1. Con el repositorio privado también lo baja si antes definís un token de GitHub con permiso
  de lectura: `$env:GITHUB_TOKEN = "<token>"`.
- **Compilarlo vos:** `npm run wordcraft:build` (necesita Rust y tarda unos 30 minutos la primera vez;
  ver [`wordcraft/README.md`](wordcraft/README.md)).

</details>

### 6. Configurar el modo local

Creá el archivo de configuración `.env.local` para que la app guarde todo en tu PC y abra sin pedir
inicio de sesión:

```powershell
Set-Content .env.local "STORAGE_MODE=local" -Encoding ascii
```

En macOS o Linux: `echo "STORAGE_MODE=local" > .env.local`

> Si lo creás a mano con el Bloc de notas, fijate que se llame exactamente `.env.local` y no
> `.env.local.txt`. Las demás opciones están explicadas en [`.env.example`](.env.example).

### 7. Iniciar la app

```powershell
npm run iniciar
```

- **La primera vez compila la app**, lo que tarda entre 1 y 3 minutos. Las siguientes veces abre al
  instante.
- Al terminar se abre **<http://localhost:3000>** en su propia ventana del navegador predeterminado
  (Brave, Chrome o Edge), sin pestañas ni barra de direcciones.
- La app sigue funcionando aunque cierres la terminal o el navegador. Para detenerla:
  `npm run detener`.

La app abre directamente en el **Inicio**, vacío: creá tu primera carpeta con **Nueva carpeta** y,
adentro, tus documentos. Tu nombre y tu foto se cambian en **Perfil**. Tus documentos se guardan en la
carpeta `data/` de la app. **Esa carpeta es tuya: hacé copia de
seguridad de ella.**

### 8. (Opcional, Windows) Icono en el escritorio

```powershell
npm run instalar-accesos
```

Crea el icono **Mi espacio** en el escritorio y hace que la app arranque sola al entrar a Windows.
Para quitar las dos cosas: `npm run quitar-accesos`.

## Uso diario

| Comando | Qué hace |
|---|---|
| `npm run iniciar` | Arranca la app (si no estaba funcionando) y la abre |
| `npm run detener` | Detiene la app |
| `npm run estado` | Dice si está funcionando y en qué modo |
| `npm run local` | Igual que `iniciar`, pero fuerza el modo local aunque haya otra configuración |
| `npm run instalar-accesos` / `quitar-accesos` | Windows: icono en el escritorio y arranque automático |

- La app se reinicia sola si falla y se vuelve a compilar sola cuando cambia el código.
- Registro (para cuando algo falla): `data/logs/server.log`.
- Solo acepta conexiones de tu propia computadora.

## Para que el editor ande bien

- **Aceleración por hardware prendida.** WordCraft se dibuja con la placa de video. Si el navegador la
  tiene apagada, el editor va lento: escribir o borrar tarda uno o dos segundos y las flechas se traban.
  - Brave: `brave://settings/system` → **Usar la aceleración de gráficos cuando esté disponible** → Reiniciar.
  - Chrome: `chrome://settings/system` → **Usar la aceleración de gráficos cuando esté disponible**.
  - Edge: `edge://settings/system` → **Usar la aceleración de gráficos cuando esté disponible**.
- **Fuentes.** El editor usa las fuentes instaladas en tu PC. Los documentos nuevos están en **Aptos**
  (la fuente actual de Word). Si no la tenés, aparece un triángulo rojo en el cuadro de fuente y el
  aviso *Get the Missing Fonts*. Instalala gratis desde
  [Microsoft](https://www.microsoft.com/download/details.aspx?id=106087): descomprimí el zip,
  seleccioná los `.ttf` y hacé **clic derecho → Instalar para todos los usuarios**. Después recargá
  la app.

## Opcional: Google Drive, cuentas y conexiones

Todo esto es opcional. Sin configurar nada, la app funciona completa en tu PC.

- **Google (iniciar sesión, copias en Drive, enviar por Gmail):** seguí
  [`docs/GOOGLE_SETUP.md`](docs/GOOGLE_SETUP.md). Con Google configurado, la app pide
  *Continuar con Google*. Si querés seguir sin iniciar sesión, agregá `LOGIN=off` a `.env.local`.
- **Discord y Steam** (se muestran en tu perfil): [`docs/CONEXIONES.md`](docs/CONEXIONES.md).
- **Publicarla en internet** (HTTPS, con Caddy): [`deploy/README.md`](deploy/README.md).

Las claves van **solo** en `.env.local` o se cargan desde la pantalla **Conexiones**. Nunca las subas
al repositorio (`.env.local` y `data/` ya están excluidos en `.gitignore`).

## Actualizar

1. Detené la app: `npm run detener`.
2. Bajá la versión nueva:
   - **Con Git:** `git pull`.
   - **Sin Git:** descomprimí el ZIP nuevo en otra carpeta y copiá a ella tu carpeta `data/` y tu
     archivo `.env.local`.
3. Corré `npm install`.
4. Corré `npm run preparar`. Es obligatorio si usaste un ZIP nuevo o si hay un Release nuevo del
   editor; en ese caso, primero descargá su zip.
5. Iniciá la app: `npm run iniciar`. La primera vez vuelve a compilar.

## Problemas comunes

| Qué pasa | Solución |
|---|---|
| `node` o `npm` *no se reconoce como un comando* | Instalá Node.js y abrí una terminal **nueva** (la que estaba abierta no ve la instalación). |
| PowerShell: *la ejecución de scripts está deshabilitada en este sistema* | Corré una vez `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` y respondé **S**. También podés escribir `npm.cmd` en lugar de `npm`. |
| `npm run preparar` dice que no pudo descargar el editor | El repositorio es privado: descargá `wordcraft-editor-0.19.1.zip` desde el [Release](https://github.com/pantuflonn/mi-espacio/releases/tag/editor-0.19.1), dejalo en Descargas sin descomprimir y volvé a correr el comando. |
| *El archivo no coincide con el publicado* | La descarga se cortó o es otro archivo: bajalo de nuevo. |
| La app pide iniciar sesión o muestra un problema de configuración | Revisá que exista `.env.local` con `STORAGE_MODE=local` (y que no se llame `.env.local.txt`). |
| *El puerto 3000 está ocupado* | Hay otro programa usando ese puerto, a veces una terminal con `npm run dev`: cerralo. |
| El editor va lento o las flechas no responden | Prendé la aceleración por hardware del navegador ([ver arriba](#para-que-el-editor-ande-bien)). |
| Triángulo rojo en la fuente o el aviso *Get the Missing Fonts* | Instalá la fuente que falta (normalmente Aptos) en Windows y recargá la app. |
| *No se encontró el editor en /wordcraft/* | Falta el paso 5: `npm run preparar`. |
| Algo más | Mirá el final de `data/logs/server.log` y [`docs/LIMITACIONES.md`](docs/LIMITACIONES.md). |

## Desarrollo y pruebas

```powershell
npm run dev          # modo desarrollo: se recarga con cada cambio (solo para modificar el código)
npm run typecheck    # revisa los tipos
npm test             # pruebas unitarias
```

Las pruebas en navegador real (`tests/e2e/`) necesitan la app funcionando y la ruta de Chrome o Edge:

```powershell
$env:BASE_URL = "http://localhost:3000"
$env:CHROME_PATH = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
npm run test:e2e
```

Lo mejor es correrlas contra una copia aparte, con otro puerto y otra carpeta de datos. El detalle
está en [`docs/PRUEBAS.md`](docs/PRUEBAS.md).

## Estructura del proyecto

```
src/app/              páginas (Next.js App Router) y API (src/app/api/**/route.ts)
src/server/           lógica del servidor: carpetas y documentos, guardado y versiones, cuentas,
                      perfiles, conexiones, fuentes de la PC, SQLite
src/client/           interfaz (React); editor/ es el puente con WordCraft y la cola de guardado
scripts/              iniciar y detener, accesos directos, instalar el editor y el lector
wordcraft/            parche del editor, compilación y diccionarios de español
docs/                 arquitectura, Google, conexiones, lectura, pruebas, limitaciones
tests/                pruebas unitarias y en navegador; Google, Discord y Steam simulados
deploy/               ejemplo para publicarla con HTTPS
```

Más documentación: [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md),
[`docs/LECTURA.md`](docs/LECTURA.md), [`docs/LIMITACIONES.md`](docs/LIMITACIONES.md) y
[`wordcraft/README.md`](wordcraft/README.md).

## Licencia

© 2026 pantuflonn. **Todos los derechos reservados.** El código de este repositorio no tiene una
licencia de uso libre: tener acceso a él no da permiso para copiarlo, modificarlo, distribuirlo ni
venderlo sin autorización escrita del autor.

Partes de terceros, cada una con su propia licencia:

- **WordCraft** (editor y lector): MIT o Apache-2.0, a elección. Sus avisos (`LICENSE-MIT`,
  `LICENSE-APACHE`, `NOTICE`, `ATTRIBUTION.md`) se instalan junto al editor. La marca no está cubierta
  por esa licencia.
- **Diccionarios de español** (`wordcraft/dictionaries/es`, proyecto RLA-ES): usados bajo la MPL. Ver
  [`wordcraft/dictionaries/es/LICENSE.md`](wordcraft/dictionaries/es/LICENSE.md).
- **Next.js, React, zod y fflate:** licencia MIT, se instalan con `npm install`.
