import { config } from "../config";
import { HttpError } from "../http";
import { consumeState, safeReturnTo } from "../google/oauth";
import type { User } from "../session";
import { deleteConnection, getConnection, markConnectionError, newState, saveConnection, showOnProfile, updateAccount } from "./store";
import type { ConnectionDTO } from "@/shared/types";

/**
 * Steam: «Sign in through Steam» (OpenID 2.0, Steam's own sign-in for websites). Steam confirms
 * the SteamID; the app gets no password and no token, so there is nothing to revoke later. The
 * profile's name and avatar come from the Steam Web API when STEAM_WEB_API_KEY is set, otherwise
 * from the public profile (a private profile shows only its SteamID).
 */

const OPENID = () => process.env.STEAM_OPENID_URL ?? "https://steamcommunity.com/openid/login";
const API = () => (process.env.STEAM_API_BASE ?? "https://api.steampowered.com").replace(/\/+$/, "");
const COMMUNITY = () => (process.env.STEAM_COMMUNITY_BASE ?? "https://steamcommunity.com").replace(/\/+$/, "");
const NS = "http://specs.openid.net/auth/2.0";
const SELECT = "http://specs.openid.net/auth/2.0/identifier_select";
const CLAIMED = /^https?:\/\/steamcommunity\.com\/openid\/id\/(\d{17})$/;

const returnUrl = (state: string) => `${config.appUrl}/api/connections/steam/callback?state=${encodeURIComponent(state)}`;

export function status(user: User): ConnectionDTO {
  const c = getConnection(user.id, "steam");
  return {
    id: "steam",
    name: "Steam",
    group: "personal",
    description: "Muestra tu perfil de Steam en tu perfil.",
    state: !c ? "disconnected" : c.error ? "error" : "connected",
    account: c ? { id: c.accountId, name: c.accountName, url: c.accountUrl, avatarUrl: c.avatarUrl } : null,
    permissions: [
      "Confirmar tu SteamID con el inicio de sesión de Steam (la app no recibe tu contraseña).",
      config.steamWebApiKey ? "Leer tu nombre y avatar públicos con la Web API de Steam." : "Leer tu nombre y avatar del perfil público de Steam.",
    ],
    error: c?.error ?? null,
    setup: null,
    connectedAt: c?.connectedAt ?? null,
    connectUrl: "/api/connections/steam/start",
    canDisconnect: !!c,
    revokesAtProvider: false,
    showOnProfile: showOnProfile(user.id, "steam"),
  };
}

export function startUrl(user: User, returnTo: string): string {
  const state = newState("steam", user.id, safeReturnTo(returnTo));
  const params = new URLSearchParams({
    "openid.ns": NS,
    "openid.mode": "checkid_setup",
    "openid.return_to": returnUrl(state),
    "openid.realm": config.appOrigin,
    "openid.identity": SELECT,
    "openid.claimed_id": SELECT,
  });
  return `${OPENID()}?${params}`;
}

/** The public name and avatar of a SteamID. */
async function summary(steamId: string): Promise<{ accountName: string; accountUrl: string; avatarUrl: string | null }> {
  const fallback = { accountName: `SteamID ${steamId}`, accountUrl: `https://steamcommunity.com/profiles/${steamId}`, avatarUrl: null as string | null };
  try {
    if (config.steamWebApiKey) {
      const res = await fetch(`${API()}/ISteamUser/GetPlayerSummaries/v0002/?key=${encodeURIComponent(config.steamWebApiKey)}&steamids=${steamId}`);
      if (res.ok) {
        const p = ((await res.json()) as { response?: { players?: { personaname?: string; profileurl?: string; avatarfull?: string }[] } }).response?.players?.[0];
        if (p?.personaname) return { accountName: p.personaname, accountUrl: p.profileurl || fallback.accountUrl, avatarUrl: p.avatarfull ?? null };
      }
    }
    const res = await fetch(`${COMMUNITY()}/profiles/${steamId}/?xml=1`);
    if (res.ok) {
      const xml = await res.text();
      const tag = (name: string) => new RegExp(`<${name}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${name}>`).exec(xml)?.[1]?.trim() || null;
      const name = tag("steamID");
      if (name) return { accountName: name, accountUrl: fallback.accountUrl, avatarUrl: tag("avatarFull") };
    }
  } catch (e) {
    console.warn("[steam] profile", e instanceof Error ? e.message : e);
  }
  return fallback;
}

/**
 * Steam's redirect back. The answer is checked with Steam itself (check_authentication): a
 * forged return URL is refused, and the state can be used only once, by the user who started.
 */
export async function callback(params: URLSearchParams, user: User): Promise<string> {
  const state = params.get("state");
  const pending = state ? consumeState(state) : null;
  if (!pending || pending.kind !== "steam" || pending.userId !== user.id) throw new HttpError(400, "bad_state", "Solicitud vencida o inválida. Probá de nuevo.");
  if (params.get("openid.mode") === "cancel") throw new HttpError(400, "denied", "Cancelaste el inicio de sesión en Steam.");
  if (params.get("openid.mode") !== "id_res") throw new HttpError(400, "bad_response", "Steam no confirmó la cuenta.");
  if (params.get("openid.op_endpoint") !== OPENID()) throw new HttpError(400, "bad_response", "La respuesta no vino de Steam.");
  if (params.get("openid.return_to") !== returnUrl(state!)) throw new HttpError(400, "bad_response", "La respuesta de Steam no corresponde a este pedido.");
  const claimed = CLAIMED.exec(params.get("openid.claimed_id") ?? "");
  if (!claimed || params.get("openid.identity") !== params.get("openid.claimed_id")) throw new HttpError(400, "bad_response", "Steam no devolvió un SteamID válido.");
  const check = new URLSearchParams();
  for (const [k, v] of params) if (k.startsWith("openid.")) check.set(k, v);
  check.set("openid.mode", "check_authentication");
  const res = await fetch(OPENID(), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: check }).catch(() => null);
  if (!res) throw new HttpError(503, "steam_unreachable", "No se pudo contactar a Steam para confirmar la cuenta.");
  const text = await res.text();
  if (!res.ok || !/^is_valid\s*:\s*true\s*$/m.test(text)) throw new HttpError(400, "steam_invalid", "Steam no confirmó la cuenta.");
  const steamId = claimed[1];
  saveConnection(user.id, "steam", { accountId: steamId, ...(await summary(steamId)), scope: "openid" });
  return pending.returnTo === "/" ? "/conexiones?conectado=steam" : pending.returnTo;
}

export async function refresh(user: User) {
  const c = getConnection(user.id, "steam");
  if (!c) throw new HttpError(404, "not_connected", "Steam no está conectado.");
  try {
    updateAccount(user.id, "steam", await summary(c.accountId));
  } catch (e) {
    markConnectionError(user.id, "steam", e instanceof Error ? e.message : "No se pudo leer el perfil de Steam.");
    throw e;
  }
}

export async function disconnect(user: User) {
  deleteConnection(user.id, "steam");
}
