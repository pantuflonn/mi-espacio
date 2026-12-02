import fs from "node:fs";
import path from "node:path";
import type { NextRequest } from "next/server";
import { config, googleConfigured, loginMode } from "./config";
import { isDesktop } from "./escritorio";
import { HttpError, badRequest } from "./http";
import { isAdmin, type User } from "./session";

/**
 * Setting up Google and Discord from Conexiones, without editing files by hand: the app writes the
 * credentials the person created (Google Cloud, Discord Developer Portal) into `.env.local` and
 * restarts itself so they take effect.
 *
 * Only on this PC: local mode, no accounts (the app opens directly) and a request from this same
 * computer. A server published online is configured in its `.env` as before.
 */

export type SetupService = "google" | "discord";

export interface SetupInfo {
  allowed: boolean;
  reason: string | null;
  /** The redirect address each service must have registered, exactly. */
  redirects: { google: string; discord: string };
}

function fromThisPc(req: NextRequest): boolean {
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

/**
 * Whether the services' keys can be loaded from the app here. Only the administrator (in local mode
 * without accounts, the one person using this PC), only in local mode, and only from the computer
 * the app runs on: a server published online keeps them in its `.env`.
 */
export function setupInfo(req: NextRequest, user: User | null = null): SetupInfo {
  const redirects = {
    google: `${config.appUrl}/api/auth/google/callback`,
    discord: `${config.appUrl}/api/connections/discord/callback`,
  };
  if (loginMode() === "google" && !(user && isAdmin(user))) {
    return { allowed: false, reason: "Solo la cuenta administradora puede configurar los servicios de la app.", redirects };
  }
  if (config.storageMode !== "local") {
    return { allowed: false, reason: "En esta instalación las claves se configuran en el archivo .env del servidor (ver docs/GOOGLE_SETUP.md y docs/CONEXIONES.md).", redirects };
  }
  if (!fromThisPc(req)) return { allowed: false, reason: "Las claves solo se pueden cargar desde la misma computadora donde corre la app.", redirects };
  return { allowed: true, reason: null, redirects };
}

const GOOGLE_ID = /^[0-9]{6,}-[a-z0-9]{8,}\.apps\.googleusercontent\.com$/;
const GOOGLE_SECRET = /^[A-Za-z0-9_-]{16,100}$/;
const DISCORD_ID = /^[0-9]{15,22}$/;
const DISCORD_SECRET = /^[A-Za-z0-9_-]{16,100}$/;

/** Checks the pasted values and writes them to `.env.local` (keeping everything else in it). */
export function saveCredentials(req: NextRequest, body: unknown, user: User | null = null): { restarting: boolean } {
  const info = setupInfo(req, user);
  if (!info.allowed) throw new HttpError(403, "setup_not_here", info.reason ?? "No disponible");
  const b = (body ?? {}) as { service?: unknown; clientId?: unknown; clientSecret?: unknown };
  const service = b.service === "google" || b.service === "discord" ? b.service : null;
  if (!service) throw badRequest("Servicio inválido");
  const clientId = typeof b.clientId === "string" ? b.clientId.trim() : "";
  const clientSecret = typeof b.clientSecret === "string" ? b.clientSecret.trim() : "";

  const values: Record<string, string> = {};
  if (service === "google") {
    if (!GOOGLE_ID.test(clientId)) throw badRequest("El ID de cliente de Google tiene que terminar en «.apps.googleusercontent.com». Copialo entero.");
    if (!GOOGLE_SECRET.test(clientSecret)) throw badRequest("El secreto de cliente no parece válido (suele empezar con «GOCSPX-»). Copialo entero.");
    values.GOOGLE_CLIENT_ID = clientId;
    values.GOOGLE_CLIENT_SECRET = clientSecret;
    // Without accounts, the app keeps opening directly on this PC: Google is used for Drive and
    // Gmail, and signing in is turned on separately (Ajustes › Administración). With accounts on,
    // signing in stays as it is.
    if (loginMode() === "none") values.LOGIN = "off";
  } else {
    if (!DISCORD_ID.test(clientId)) throw badRequest("El Client ID de Discord es un número largo (unos 18 o 19 dígitos). Copialo entero.");
    if (!DISCORD_SECRET.test(clientSecret)) throw badRequest("El Client Secret de Discord no parece válido. Copialo entero (botón «Reset Secret» › copiar).");
    values.DISCORD_CLIENT_ID = clientId;
    values.DISCORD_CLIENT_SECRET = clientSecret;
  }
  writeEnvLocal(values);
  return { restarting: restartToApply(service) };
}

/**
 * Turns on signing in with Google on this PC (LOGIN=on): from then on the app asks for a Google
 * account, the first one that signs in keeps the documents already here and becomes the
 * administrator, and others can create theirs while sign-up is open. Only from the PC, by the
 * person using it, once Google is configured.
 */
export function enableGoogleLogin(req: NextRequest, user: User): { restarting: boolean } {
  if (loginMode() === "google") return { restarting: false };
  // Google sign-in opens in the person's browser, so the session would stay there, not in the app.
  if (isDesktop()) throw badRequest("La app de escritorio ya se abre con tu cuenta: no hace falta iniciar sesión.");
  const info = setupInfo(req, user);
  if (!info.allowed) throw new HttpError(403, "setup_not_here", info.reason ?? "No disponible");
  if (!googleConfigured()) throw badRequest("Primero configurá Google desde Conexiones (ID y secreto de cliente).");
  writeEnvLocal({ LOGIN: "on" });
  return { restarting: restartToApply("inicio de sesión con Google") };
}

/**
 * The settings are read when the server starts. Under the app's supervisor (npm run iniciar, the
 * desktop icon) a stopped server is started again within a second or two.
 */
function restartToApply(what: string): boolean {
  const supervised = process.env.MI_ESPACIO_SUPERVISED === "1";
  if (supervised) {
    setTimeout(() => {
      console.log(`[setup] ${what} configurado: reiniciando para aplicarlo`);
      process.exit(0);
    }, 700);
  }
  return supervised;
}

/**
 * Sets these keys in `.env.local`, replacing their lines or adding them at the end. The desktop app
 * keeps its settings elsewhere (MI_ESPACIO_ENV_FILE, in the user's data folder): the program's own
 * folder may be read-only, and it is replaced on every update.
 */
function writeEnvLocal(values: Record<string, string>) {
  const file = process.env.MI_ESPACIO_ENV_FILE || path.join(/* turbopackIgnore: true */ process.cwd(), ".env.local");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    /* not there yet */
  }
  const lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`).test(l));
    if (at >= 0) lines[at] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
  }
  fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
}
