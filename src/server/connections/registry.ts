import { config, googleConfigured } from "../config";
import { db } from "../db";
import { HttpError } from "../http";
import { grantInfo, revokeAllGoogle, revokeGrant } from "../google/oauth";
import type { User } from "../session";
import { storageWhere } from "../storage-choice";
import * as discord from "./discord";
import * as steam from "./steam";
import { APP_NAME } from "@/shared/brand";
import type { ConnectionDTO, ConnectionId } from "@/shared/types";

/**
 * Every external service the account can link, each through its own adapter (its sign-in,
 * permissions and API calls live in its module, apart from the editor and the folders). Adding a
 * service = one adapter + one entry here. Services not implemented yet are listed as «soon» and
 * never shown as connected.
 */

const GOOGLE_SETUP = "Faltan las claves de Google (las mismas sirven para Drive y Gmail). Tocá «Configurar» y seguí los pasos: lleva unos 10 minutos.";

function googleError(userId: string, kind: "drive" | "gmail"): string | null {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = ?").get(userId, `grant.${kind}.error`) as { value: string } | undefined;
  return row?.value ?? null;
}

export function driveCounts(userId: string): { inDrive: number; pending: number; errors: number } {
  const r = db()
    .prepare(
      `SELECT SUM(drive_id IS NOT NULL AND drive_status = 'synced') AS synced, SUM(drive_status = 'pending') AS pending,
              SUM(drive_status IN ('error', 'conflict')) AS errors FROM documents WHERE user_id = ? AND deleted_at IS NULL`,
    )
    .get(userId) as { synced: number | null; pending: number | null; errors: number | null };
  return { inDrive: r.synced ?? 0, pending: r.pending ?? 0, errors: r.errors ?? 0 };
}

export function driveSaveAll(userId: string): boolean {
  const row = db().prepare("SELECT value FROM preferences WHERE user_id = ? AND key = 'storage.driveAll'").get(userId) as { value: string } | undefined;
  return row?.value === "1";
}

function googleDrive(user: User): ConnectionDTO {
  const g = grantInfo(user.id, "drive");
  // Drive holds the documents (drive mode, or online for whoever chose it): it can't be disconnected.
  const primary = storageWhere(user.id) === "drive";
  const onDevice = config.storageMode === "online" && !primary;
  const error = g.connected ? null : googleError(user.id, "drive");
  return {
    id: "google-drive",
    name: "Google Drive",
    group: "google",
    description: primary
      ? "Donde se guardan tus documentos, en una carpeta propia de la aplicación."
      : onDevice
      ? `Tus documentos se guardan en tu PC: Drive no hace falta para usar ${APP_NAME}.`
      : "Guarda copias de tus documentos en tu Drive, además de (o en lugar de) esta PC.",
    state: !googleConfigured() ? "unconfigured" : g.connected ? "connected" : error ? "error" : "disconnected",
    account: g.connected ? { id: null, name: g.account ?? "", url: null, avatarUrl: null } : null,
    permissions: ["Ver y modificar solo los archivos que crea esta aplicación (permiso «drive.file»). El resto de tu Drive no lo ve."],
    error,
    setup: googleConfigured() ? null : GOOGLE_SETUP,
    connectedAt: null,
    connectUrl: googleConfigured() ? "/api/auth/google/start?kind=drive&returnTo=%2Fconexiones%3Fconectado%3Ddrive" : null,
    canDisconnect: g.connected && !primary,
    revokesAtProvider: false,
    drive: { saveAll: driveSaveAll(user.id), primary, ...driveCounts(user.id) },
  };
}

function gmail(user: User): ConnectionDTO {
  const g = grantInfo(user.id, "gmail");
  const error = g.connected ? null : googleError(user.id, "gmail");
  return {
    id: "gmail",
    name: "Gmail",
    group: "google",
    description: "Envía documentos por correo como adjunto, desde la barra del documento.",
    state: !googleConfigured() ? "unconfigured" : g.connected ? "connected" : error ? "error" : "disconnected",
    account: g.connected ? { id: null, name: g.account ?? "", url: null, avatarUrl: null } : null,
    permissions: ["Enviar correos en tu nombre (permiso «gmail.send»). No puede leer tu correo."],
    error,
    setup: googleConfigured() ? null : GOOGLE_SETUP,
    connectedAt: null,
    connectUrl: googleConfigured() ? "/api/auth/google/start?kind=gmail&returnTo=%2Fconexiones%3Fconectado%3Dgmail" : null,
    canDisconnect: g.connected,
    revokesAtProvider: false,
  };
}

function soon(id: ConnectionId, name: string, group: ConnectionDTO["group"], description: string): ConnectionDTO {
  return {
    id,
    name,
    group,
    description,
    state: "soon",
    account: null,
    permissions: [],
    error: null,
    setup: "Todavía no está disponible.",
    connectedAt: null,
    connectUrl: null,
    canDisconnect: false,
    revokesAtProvider: false,
  };
}

export function listConnections(user: User): ConnectionDTO[] {
  return [
    googleDrive(user),
    gmail(user),
    soon("google-classroom", "Google Classroom", "google", "Consultar cursos, actividades y entregas."),
    soon("outlook", "Outlook", "microsoft", "Enviar documentos por correo con tu cuenta de Microsoft."),
    discord.status(user),
    steam.status(user),
  ];
}

export function getConnectionDTO(user: User, id: string): ConnectionDTO {
  const c = listConnections(user).find((x) => x.id === id);
  if (!c) throw new HttpError(404, "not_found", "Servicio desconocido");
  return c;
}

/** Where «Conectar» goes for services with their own consent flow here (Discord, Steam). */
export function startUrl(user: User, id: string, returnTo: string): string {
  if (id === "discord") return discord.startUrl(user, returnTo);
  if (id === "steam") return steam.startUrl(user, returnTo);
  const c = getConnectionDTO(user, id);
  if (!c.connectUrl) throw new HttpError(409, "unavailable", c.setup ?? "Este servicio no se puede conectar todavía.");
  return c.connectUrl;
}

export async function callback(user: User, id: string, params: URLSearchParams): Promise<string> {
  if (id === "discord") return discord.callback(params, user);
  if (id === "steam") return steam.callback(params, user);
  throw new HttpError(404, "not_found", "Servicio desconocido");
}

export async function disconnect(user: User, id: string): Promise<void> {
  if (id === "discord") return discord.disconnect(user);
  if (id === "steam") return steam.disconnect(user);
  if (id === "gmail") return revokeGrant(user.id, "gmail");
  if (id === "google-drive") {
    if (storageWhere(user.id) === "drive") throw new HttpError(409, "primary_storage", "Drive es donde se guardan tus documentos: no se puede desconectar.");
    assertNoDriveOnly(user);
    db().prepare("UPDATE documents SET drive_status = NULL, drive_error = NULL WHERE user_id = ? AND drive_status IN ('pending', 'error')").run(user.id);
    return revokeGrant(user.id, "drive");
  }
  throw new HttpError(409, "unavailable", "Este servicio no está conectado.");
}

/** Documents kept only in Drive would be out of reach without it. */
function assertNoDriveOnly(user: User) {
  const n = (db().prepare("SELECT COUNT(*) AS n FROM documents WHERE user_id = ? AND deleted_at IS NULL AND storage_choice = 'drive'").get(user.id) as { n: number }).n;
  if (n > 0) {
    throw new HttpError(409, "drive_only_documents", `Tenés ${n} documento${n > 1 ? "s" : ""} guardado${n > 1 ? "s" : ""} solo en Drive. Pasalo${n > 1 ? "s" : ""} a «Esta PC» o a «PC y Drive» antes de desconectar.`);
  }
}

export async function refresh(user: User, id: string): Promise<void> {
  if (id === "discord") return discord.refresh(user);
  if (id === "steam") return steam.refresh(user);
  throw new HttpError(409, "unavailable", "Este servicio no tiene nada para actualizar.");
}

/** Withdraws every Google permission at Google itself (Drive and Gmail; signing in keeps working). */
export async function revokeGoogle(user: User): Promise<void> {
  if (storageWhere(user.id) === "drive") throw new HttpError(409, "primary_storage", "En este modo tus documentos están en Drive: revocar dejaría la app sin acceso a ellos.");
  assertNoDriveOnly(user);
  await revokeAllGoogle(user.id);
}
