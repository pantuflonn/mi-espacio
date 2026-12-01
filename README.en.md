# Mi espacio

[Español](README.md) · **English**

Mi espacio ("My space") is a personal app for writing and keeping notes, like a Word of your own. It
has folders with covers, documents with covers and a full word processor,
[WordCraft](https://github.com/storytold/wordcraft), inside the same page. It runs on your computer
and you use it in the browser. Documents stay on your PC and, if you want, in your Google Drive too.

The interface is in Spanish.

> © 2026 pantuflonn · All rights reserved (see [License](#license)).

> **Just want to use it?** Get the Windows app at **https://miiseik.pages.dev**: it installs with one
> click and updates itself. What follows is for running it from the source code.

---

## Contents

1. [Features](#features)
2. [Requirements](#requirements)
3. [Step-by-step installation](#step-by-step-installation)
4. [Everyday use](#everyday-use)
5. [Keeping the editor fast](#keeping-the-editor-fast)
6. [Optional: Google Drive, accounts and connections](#optional-google-drive-accounts-and-connections)
7. [Updating](#updating)
8. [Troubleshooting](#troubleshooting)
9. [Development and tests](#development-and-tests)
10. [Project layout](#project-layout)
11. [License](#license)

---

## Features

- **Home:** your folders in one row, each with its own cover (create, rename, change the cover, sort
  by dragging or by name or date), and **Recientes** (recent), which shows the last documents you opened.
- **Folder:** its documents with their covers. You can create a document (.docx), upload files (also by
  dragging them), rename, move, download, see the version history, send by email and delete.
- **Editor (WordCraft 0.19.1):** opens DOCX, DOC, ODT, RTF, TXT, Markdown, HTML and LaTeX, and
  exports to PDF. It saves by itself about 2 seconds after you stop typing. It has Spanish spell
  checking (Spain, Argentina/Latin America and Mexico) and uses the fonts installed on your PC
  (Calibri, Arial, Aptos…).
- **Safe saving:** if the connection drops or you close the tab, the changes wait in the browser and are
  saved later. It never overwrites a newer version: in that case it saves a copy.
- **Profile, Favorites and reading view:** photo, name, bio and your Discord and Steam accounts. Up to 4
  favorite documents that other people read without being able to change them, and can comment on.
- **Settings (Ajustes):** light, dark or system theme (the editor follows it too), a sidebar that stays
  or hides by itself, where each document is stored, sessions and connected services.
- **Connections (optional):** Google Drive, Gmail, Discord and Steam.

## Requirements

| What | Details |
|---|---|
| System | Windows 10/11 (tested), macOS or Linux |
| [Node.js](https://nodejs.org) | **22.13 or newer** (the LTS version is fine). It includes `npm`. |
| Browser | An up-to-date Chrome, Edge or Brave, with **hardware acceleration turned on** (see [below](#keeping-the-editor-fast)) |
| Disk space | About 550 MB (dependencies and both WordCraft builds) |

You don't need Rust, Visual Studio, a database server or Google: the database is the SQLite built into Node.

## Step-by-step installation

The commands in this guide are for **PowerShell** on Windows. On macOS and Linux, in the Terminal,
they are the same except where noted.

### 1. Install Node.js

1. Download the **LTS** version from <https://nodejs.org> and install it with the default options.
2. Open a **new** PowerShell window and check the version:

   ```powershell
   node -v
   ```

   It must say `v22.13.0` or a higher number.

### 2. Download the code

Pick one of these:

- **Without Git (easiest):** on the repository page, click
  **Code → Download ZIP** and unzip it wherever you want the app, for example `C:\Mi espacio`.
- **With Git:**

  ```powershell
  git clone https://github.com/pantuflonn/mi-espacio.git "C:\Mi espacio"
  ```

### 3. Open a terminal in the folder

In File Explorer, open the app's folder, right-click an empty area and choose **Open in Terminal**.
You can also open PowerShell and go to the folder:

```powershell
cd "C:\Mi espacio"
```

Type all the following commands in that terminal.

### 4. Install the dependencies

```powershell
npm install
```

It takes a minute or two and creates the `node_modules` folder. Messages starting with `npm warn` are
not errors: you can ignore them.

> If PowerShell says *running scripts is disabled on this system*, see
> [Troubleshooting](#troubleshooting).

### 5. Install the editor and the reader

The app uses two copies of WordCraft:

- **The editor**, where you write. It is a build made for this app, with autosave, live theme
  changes and Spanish spell checking. It is published in this repository's **Releases**.
- **The reader**, for reading other people's Favorites. It is WordCraft's official build and it
  downloads by itself.

Install both with one command:

```powershell
npm run preparar
```

The command downloads the editor (`wordcraft-editor-0.19.1-2.zip`, about 24 MB) from the
[**editor-0.19.1-2**](https://github.com/pantuflonn/mi-espacio/releases/tag/editor-0.19.1-2) release,
checks that it is exactly the published file (SHA-256) and installs it in `public/wordcraft`. Then it
downloads the official reader into `public/wordcraft-lector`.

<details>
<summary>Other ways to get the editor</summary>

- **Offline, or if the download fails:** download `wordcraft-editor-0.19.1-2.zip` from the
  [release](https://github.com/pantuflonn/mi-espacio/releases/tag/editor-0.19.1-2) and leave it, zipped,
  in **Downloads** or in the app's folder. `npm run preparar` uses it instead of downloading it.
- **Zip in another folder:** `node scripts/install-editor.mjs --zip "D:\path\wordcraft-editor-0.19.1-2.zip"`.
- **Build it yourself:** `npm run wordcraft:build` (needs Rust and takes about 30 minutes the first
  time; see [`wordcraft/README.md`](wordcraft/README.md), in Spanish).

</details>

### 6. Set up local mode

Create the settings file `.env.local` so the app keeps everything on your PC and opens without
asking you to sign in:

```powershell
Set-Content .env.local "STORAGE_MODE=local" -Encoding ascii
```

On macOS or Linux: `echo "STORAGE_MODE=local" > .env.local`

> If you create it by hand in Notepad, make sure it is named exactly `.env.local` and not
> `.env.local.txt`. The other options are explained in [`.env.example`](.env.example).

### 7. Start the app

```powershell
npm run iniciar
```

- **The first time, it builds the app**, which takes 1 to 3 minutes. After that it opens right away.
- When it's done, **<http://localhost:3000>** opens in its own window of your default browser (Brave,
  Chrome or Edge), with no tabs or address bar.
- The app keeps running after you close the terminal or the browser. To stop it: `npm run detener`.

The app opens straight to an empty **Inicio** (home): create your first folder with **Nueva carpeta**
(new folder) and your documents inside it. You change your name and photo in **Perfil** (profile). Your
documents are kept in the app's `data/` folder. **That folder holds your work: back it
up.**

### 8. (Optional, Windows) Desktop icon

```powershell
npm run instalar-accesos
```

It creates a **Mi espacio** icon on the desktop and makes the app start by itself when you sign in to
Windows. To remove both: `npm run quitar-accesos`.

## Everyday use

| Command | What it does |
|---|---|
| `npm run iniciar` | Starts the app (if it isn't running) and opens it |
| `npm run detener` | Stops the app |
| `npm run estado` | Tells you whether it is running and in which mode |
| `npm run local` | Like `iniciar`, but forces local mode whatever the settings say |
| `npm run instalar-accesos` / `quitar-accesos` | Windows: desktop icon and start at sign-in |

- The app restarts by itself if it fails, and rebuilds by itself when the code changes.
- Log (for when something goes wrong): `data/logs/server.log`.
- It only accepts connections from your own computer.

## Keeping the editor fast

- **Hardware acceleration on.** WordCraft is drawn by the graphics card. If the browser has it turned
  off, the editor is slow: typing or deleting takes a second or two and the arrow keys get stuck.
  - Brave: `brave://settings/system` → **Use graphics acceleration when available** → Relaunch.
  - Chrome: `chrome://settings/system` → **Use graphics acceleration when available**.
  - Edge: `edge://settings/system` → **Use graphics acceleration when available**.
- **Fonts.** The editor uses the fonts installed on your PC. New documents are set in **Aptos** (Word's
  current font). If you have Word (Microsoft 365), the app picks it up from Office's fonts by itself
  and there is nothing to do. If you don't have it, a red triangle appears in the font box, along with the
  *Get the Missing Fonts* notice. Install it for free from
  [Microsoft](https://www.microsoft.com/download/details.aspx?id=106087): unzip it, select the `.ttf`
  files and choose **right-click → Install for all users**. Then reload the app.

## Optional: Google Drive, accounts and connections

All of this is optional. Without setting anything up, the app works fully on your PC.

- **Google (sign-in, copies in Drive, sending with Gmail):** follow
  [`docs/GOOGLE_SETUP.md`](docs/GOOGLE_SETUP.md) (in Spanish). With Google set up, the app asks you to
  *Continuar con Google*. To keep using it without signing in, add `LOGIN=off` to `.env.local`.
- **Discord and Steam** (shown on your profile): [`docs/CONEXIONES.md`](docs/CONEXIONES.md).
- **Publishing it on the internet** (HTTPS, with Caddy): [`deploy/README.md`](deploy/README.md).

Keys go **only** in `.env.local`, or in the **Conexiones** screen. Never commit them (`.env.local` and
`data/` are already excluded in `.gitignore`).

## Updating

1. Stop the app: `npm run detener`.
2. Get the new version:
   - **With Git:** `git pull`.
   - **Without Git:** unzip the new ZIP into another folder and copy your `data/` folder and your
     `.env.local` file into it.
3. Run `npm install`.
4. Run `npm run preparar`. You need it if you used a new ZIP or if there is a new editor release; in
   that case, download its zip first.
5. Start the app: `npm run iniciar`. The first time, it builds again.

## Troubleshooting

| What happens | Fix |
|---|---|
| `node` or `npm` *is not recognized as a command* | Install Node.js and open a **new** terminal (the one that was open doesn't see the installation). |
| PowerShell: *running scripts is disabled on this system* | Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once and answer **Y**. You can also type `npm.cmd` instead of `npm`. |
| `npm run preparar` says it couldn't download the editor | Check your connection, or download `wordcraft-editor-0.19.1-2.zip` from the [release](https://github.com/pantuflonn/mi-espacio/releases/tag/editor-0.19.1-2), leave it zipped in Downloads and run the command again. |
| *El archivo no coincide con el publicado* (the file doesn't match) | The download was cut off or it is another file: download it again. |
| The app asks you to sign in or shows a settings problem | Check that `.env.local` exists with `STORAGE_MODE=local` (and isn't named `.env.local.txt`). |
| *El puerto 3000 está ocupado* (port 3000 is in use) | Another program is using that port, sometimes a terminal running `npm run dev`: close it. |
| The editor is slow or the arrow keys don't respond | Turn on the browser's hardware acceleration ([see above](#keeping-the-editor-fast)). |
| Red triangle in the font box, or the *Get the Missing Fonts* notice | Install the missing font (usually Aptos) in Windows and reload the app. |
| *No se encontró el editor en /wordcraft/* (editor not found) | Step 5 is missing: `npm run preparar`. |
| Something else | Look at the end of `data/logs/server.log` and at [`docs/LIMITACIONES.md`](docs/LIMITACIONES.md). |

## Development and tests

```powershell
npm run dev          # development mode: reloads on every change (only for changing the code)
npm run typecheck    # type checking
npm test             # unit tests
```

The real-browser tests (`tests/e2e/`) need the app running and the path to Chrome or Edge:

```powershell
$env:BASE_URL = "http://localhost:3000"
$env:CHROME_PATH = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
npm run test:e2e
```

Ideally run them against a separate copy with another port and another data folder. Details in
[`docs/PRUEBAS.md`](docs/PRUEBAS.md).

## Project layout

```
src/app/              pages (Next.js App Router) and API (src/app/api/**/route.ts)
src/server/           server logic: folders and documents, saving and versions, accounts,
                      profiles, connections, the PC's fonts, SQLite
src/client/           interface (React); editor/ is the bridge to WordCraft and the save queue
scripts/              start and stop, shortcuts, installing the editor and the reader
wordcraft/            the editor's patch, its build and the Spanish dictionaries
docs/                 architecture, Google, connections, reading view, tests, limitations
tests/                unit and browser tests; simulated Google, Discord and Steam
deploy/               example for publishing it with HTTPS
```

More documentation (in Spanish): [`docs/ARQUITECTURA.md`](docs/ARQUITECTURA.md),
[`docs/LECTURA.md`](docs/LECTURA.md), [`docs/LIMITACIONES.md`](docs/LIMITACIONES.md) and
[`wordcraft/README.md`](wordcraft/README.md).

## License

© 2026 pantuflonn. **All rights reserved.** The code in this repository has no open-source license:
being able to see it does not give permission to copy, modify, distribute or sell it without the
author's written authorization.

Third-party parts, each under its own license:

- **WordCraft** (editor and reader): MIT or Apache-2.0, at your option. Its notices (`LICENSE-MIT`,
  `LICENSE-APACHE`, `NOTICE`, `ATTRIBUTION.md`) are installed next to the editor. Its trademark is not
  covered by that license.
- **Spanish dictionaries** (`wordcraft/dictionaries/es`, RLA-ES project): used under the MPL. See
  [`wordcraft/dictionaries/es/LICENSE.md`](wordcraft/dictionaries/es/LICENSE.md).
- **Next.js, React, zod and fflate:** MIT license, installed by `npm install`.
