import { config } from "../config";
import { HttpError } from "../http";
import { consumeState, safeReturnTo } from "../google/oauth";
import type { User } from "../session";
import { connectionTokens, deleteConnection, getConnection, markConnectionError, newState, saveConnection, showOnProfile, storeTokens, updateAccount } from "./store";
import type { ConnectionDTO } from "@/shared/types";

/**
 * Discord (OAuth2, authorization code, confidential client: the secret stays on the server).
 * Scope `identify` only: the account's id, name and avatar — no email, servers or messages.
 * Needs an application from the Discord Developer Portal (DISCORD_CLIENT_ID / _SECRET) with
 * `<APP_URL>/api/connections/discord/callback` as a redirect.
 */

const AUTH_URL = () => process.env.DISCORD_AUTH_URL ?? "https://discord.com/oauth2/authorize";
const API = () => (process.env.DISCORD_API_BASE ?? "https://discord.com/api").replace(/\/+$/, "");
const ISSUER = () => process.env.DISCORD_ISSUER ?? "https://discord.com";
const SCOPE = "identify";

export const redirectUri = () => `${config.appUrl}/api/connections/discord/callback`;
const configured = () => !!config.discordClientId && !!config.discordClientSecret;

function basicAuth(): string {
  return `Basic ${Buffer.from(`${config.discordClientId}:${config.discordClientSecret}`).toString("base64")}`;
}

interface DiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

function account(u: DiscordUser) {
  return {
    accountId: u.id,
    accountName: u.global_name || u.username,
    accountUrl: `https://discord.com/users/${u.id}`,
    avatarUrl: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null,
  };
}

export function status(user: User): ConnectionDTO {
  const c = getConnection(user.id, "discord");
  return {
    id: "discord",
    name: "Discord",
    group: "personal",
    description: "Muestra tu usuario de Discord en tu perfil.",
    state: !configured() ? "unconfigured" : !c ? "disconnected" : c.error ? "error" : "connected",
    account: c ? { id: c.accountId, name: c.accountName, url: c.accountUrl, avatarUrl: c.avatarUrl } : null,
    permissions: ["Ver tu nombre de usuario y tu avatar (permiso «identify»). No ve tu correo, tus servidores ni tus mensajes."],
    error: c?.error ?? null,
    setup: configured() ? null : "Faltan las claves de una aplicación de Discord. Tocá «Configurar» y seguí los pasos: lleva unos 5 minutos.",
    connectedAt: c?.connectedAt ?? null,
    connectUrl: configured() ? "/api/connections/discord/start" : null,
    canDisconnect: !!c,
    revokesAtProvider: true,
    showOnProfile: showOnProfile(user.id, "discord"),
  };
}

export function startUrl(user: User, returnTo: string): string {
  if (!configured()) throw new HttpError(409, "unconfigured", "Discord no está configurado en esta instalación.");
  const params = new URLSearchParams({
    response_type: "code",
    client_id: config.discordClientId,
    scope: SCOPE,
    redirect_uri: redirectUri(),
    state: newState("discord", user.id, safeReturnTo(returnTo)),
    prompt: "consent",
  });
  return `${AUTH_URL()}?${params}`;
}

async function tokenRequest(form: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_in?: number; scope?: string }> {
  const res = await fetch(`${API()}/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
    body: new URLSearchParams(form),
  }).catch(() => null);
  if (!res) throw new HttpError(503, "discord_unreachable", "No se pudo contactar a Discord.");
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
  if (!res.ok || !data.access_token) {
    throw new HttpError(res.status === 400 || res.status === 401 ? 401 : 502, data.error === "invalid_grant" ? "discord_reauth" : "discord_error", data.error === "invalid_grant" ? "Discord retiró el permiso: volvé a conectar." : `Discord rechazó la conexión (${data.error ?? res.status}).`);
  }
  return data as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
}

async function me(accessToken: string): Promise<DiscordUser> {
  const res = await fetch(`${API()}/v10/users/@me`, { headers: { Authorization: `Bearer ${accessToken}` } }).catch(() => null);
  if (!res) throw new HttpError(503, "discord_unreachable", "No se pudo contactar a Discord.");
  if (res.status === 401) throw new HttpError(401, "discord_reauth", "Discord retiró el permiso: volvé a conectar.");
  if (!res.ok) throw new HttpError(502, "discord_error", `Discord respondió ${res.status}.`);
  const u = (await res.json()) as DiscordUser;
  if (!u?.id || !u.username) throw new HttpError(502, "discord_error", "Discord no devolvió la cuenta.");
  return u;
}

/** Discord's redirect back: the state must be this user's and unused; then the code is exchanged. */
export async function callback(params: URLSearchParams, user: User): Promise<string> {
  const pending = params.get("state") ? consumeState(params.get("state")!) : null;
  if (!pending || pending.kind !== "discord" || pending.userId !== user.id) throw new HttpError(400, "bad_state", "Solicitud vencida o inválida. Probá de nuevo.");
  if (params.get("error")) throw new HttpError(400, "denied", params.get("error") === "access_denied" ? "Cancelaste el permiso en Discord." : `Discord devolvió: ${params.get("error")}`);
  const iss = params.get("iss");
  if (iss && iss !== ISSUER()) throw new HttpError(400, "bad_issuer", "La respuesta no vino de Discord.");
  const code = params.get("code");
  if (!code) throw new HttpError(400, "no_code", "Discord no devolvió un código de autorización.");
  const tokens = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri() });
  const u = await me(tokens.access_token);
  saveConnection(user.id, "discord", { ...account(u), scope: tokens.scope ?? SCOPE, tokens: { access: tokens.access_token, refresh: tokens.refresh_token, expiresIn: tokens.expires_in } });
  return pending.returnTo === "/" ? "/conexiones?conectado=discord" : pending.returnTo;
}

async function validAccessToken(user: User): Promise<string> {
  const t = connectionTokens(user.id, "discord");
  if (!t?.access) throw new HttpError(401, "discord_reauth", "Volvé a conectar Discord.");
  if (t.expiresAt === 0 || t.expiresAt - Date.now() > 60_000) return t.access;
  if (!t.refresh) throw new HttpError(401, "discord_reauth", "Volvé a conectar Discord.");
  const fresh = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh });
  storeTokens(user.id, "discord", { access: fresh.access_token, refresh: fresh.refresh_token, expiresIn: fresh.expires_in });
  return fresh.access_token;
}

/** Reads the account again (name or avatar changed in Discord). */
export async function refresh(user: User) {
  try {
    const u = await me(await validAccessToken(user));
    const a = account(u);
    updateAccount(user.id, "discord", { accountName: a.accountName, accountUrl: a.accountUrl, avatarUrl: a.avatarUrl });
  } catch (e) {
    if (e instanceof HttpError && e.status === 401) markConnectionError(user.id, "discord", e.message);
    throw e;
  }
}

/** Unlinks the account here and asks Discord to revoke the app's token. */
export async function disconnect(user: User) {
  const t = (() => {
    try {
      return connectionTokens(user.id, "discord");
    } catch {
      return null;
    }
  })();
  deleteConnection(user.id, "discord");
  const token = t?.refresh ?? t?.access;
  if (token && configured()) {
    await fetch(`${API()}/oauth2/token/revoke`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: basicAuth() },
      body: new URLSearchParams({ token, token_type_hint: t?.refresh ? "refresh_token" : "access_token" }),
    }).catch((e) => console.warn("[discord] revoke failed", e));
  }
}
