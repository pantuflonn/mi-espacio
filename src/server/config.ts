import fs from "node:fs";
import path from "node:path";

/**
 * Server configuration, read once from the environment (see .env.example).
 *
 * Storage modes: `local` (this PC: documents on the server's own disk), `drive` (every account's
 * documents in its own Google Drive) and `online` (a server published on the internet: each person
 * chooses a folder of their own computer, kept by their browser, or their Google Drive; the server
 * keeps accounts and the social side, and only copies of what each person shows on their profile).
 */
export type StorageMode = "drive" | "local" | "online";

function list(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function readConfig() {
  const appUrl = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  const storageMode: StorageMode = process.env.STORAGE_MODE === "local" ? "local" : process.env.STORAGE_MODE === "online" ? "online" : "drive";
  const isProduction = process.env.NODE_ENV === "production";
  return {
    appUrl,
    appOrigin: new URL(appUrl).origin,
    secureCookies: appUrl.startsWith("https://"),
    isProduction,
    storageMode,
    dataDir: path.resolve(/* turbopackIgnore: true */ process.cwd(), process.env.DATA_DIR ?? "./data"),
    googleClientId: process.env.GOOGLE_CLIENT_ID ?? "",
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    tokenEncryptionKey: process.env.TOKEN_ENCRYPTION_KEY ?? "",
    /** LOGIN=off keeps the local mode without accounts even once Google is configured. */
    loginOff: process.env.LOGIN === "off",
    /** OPEN_SIGNUP=1: anyone with a Google account can create one here (for a public server). */
    openSignup: process.env.OPEN_SIGNUP === "1",
    discordClientId: process.env.DISCORD_CLIENT_ID ?? "",
    discordClientSecret: process.env.DISCORD_CLIENT_SECRET ?? "",
    steamWebApiKey: process.env.STEAM_WEB_API_KEY ?? "",
    allowedEmails: list(process.env.ALLOWED_EMAILS),
    /** Accounts that administer the app. Empty: the first account that signed in (the owner). */
    adminEmails: list(process.env.ADMIN_EMAILS),
    driveRootName: process.env.DRIVE_ROOT_FOLDER_NAME?.trim() || "Mi Espacio de Trabajo",
    autosaveMs: Math.max(500, Number(process.env.WORDCRAFT_AUTOSAVE_MS ?? 2000) || 2000),
    /** page: WordCraft in the app's own document (Page Host Mode); iframe: the earlier way. */
    editorEmbed: (process.env.WORDCRAFT_EMBED === "iframe" ? "iframe" : "page") as "page" | "iframe",
    maxUploadBytes: Math.max(1, Number(process.env.MAX_UPLOAD_MB ?? 100) || 100) * 1024 * 1024,
    /** Online mode: how much each person may show on their profile (copies kept by the server). */
    publishedQuotaBytes: Math.max(1, Number(process.env.PUBLISHED_QUOTA_MB ?? 200) || 200) * 1024 * 1024,
    sessionDays: 30,
  };
}

export const config = readConfig();

export function googleConfigured(): boolean {
  return !!config.googleClientId && !!config.googleClientSecret;
}

/**
 * How people enter the app. Drive mode (a server online): always a Google account. Local mode:
 * a Google account once Google is configured (GOOGLE_CLIENT_ID/SECRET), unless LOGIN=off;
 * without it, the app opens directly for the one person using this PC, as before.
 */
export function loginMode(): "google" | "none" {
  if (config.storageMode !== "local") return "google";
  return googleConfigured() && !config.loginOff ? "google" : "none";
}

/**
 * Settings files the app can't read because of their name: on Windows, Notepad saves ".env.local"
 * as ".env.local.txt" (with file extensions hidden it looks right), or a folder was made instead.
 */
function misnamedEnvFiles(): string[] {
  try {
    return fs
      .readdirSync(/* turbopackIgnore: true */ process.cwd(), { withFileTypes: true })
      .filter((e) => /^\.?env\b/i.test(e.name) && e.name !== ".env.example" && (e.isDirectory() || /\.txt$/i.test(e.name)))
      .map((e) =>
        e.isDirectory()
          ? `«${e.name}» es una carpeta: tiene que ser un archivo de texto llamado exactamente .env.local (o .env).`
          : `El archivo «${e.name}» no se lee porque Windows le agregó «.txt»: renombralo a exactamente .env.local (o .env), sin .txt.`,
      );
  } catch {
    return [];
  }
}

/** Problems that keep the app from running safely; shown on the login page and in logs. */
export function configProblems(): string[] {
  const problems: string[] = [];
  if (config.storageMode === "local") {
    if (config.isProduction && process.env.ALLOW_LOCAL_MODE !== "1") {
      problems.push("STORAGE_MODE=local es solo para desarrollo: no tiene inicio de sesión. Usá STORAGE_MODE=drive en producción.");
    }
    return problems;
  }
  problems.push(...misnamedEnvFiles());
  if (!config.googleClientId || !config.googleClientSecret) problems.push("Faltan GOOGLE_CLIENT_ID y/o GOOGLE_CLIENT_SECRET.");
  if (!/^[A-Za-z0-9+/=_-]{43,}$/.test(config.tokenEncryptionKey)) problems.push("TOKEN_ENCRYPTION_KEY debe ser una clave de 32 bytes en base64 (npm run genkey).");
  const localHost = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(config.appUrl);
  if (config.isProduction && !config.secureCookies && !localHost) problems.push("APP_URL debe usar https:// (solo http://localhost se permite sin HTTPS).");
  return problems;
}
