import { getConnection, showOnProfile } from "../connections/store";
import type { User } from "../session";
import type { PublicProfileDTO } from "@/shared/types";
import { CloudError, cloudRequest } from "./request";

/**
 * Steam and Discord on the profile, for everyone (0.4.6). This PC confirms the account with Steam
 * or Discord (connections/steam.ts, discord.ts) and puts its public part (name, link, photo) on the
 * person's profile in the cloud, table `linked_accounts`; whether it shows is the person's choice
 * (Ajustes › Conexiones, «Mostrar en el perfil»). The database lets each one write only their own,
 * and others read it only if they can see the profile (supabase/migrations).
 *
 * What comes from the cloud was written by someone else's PC: before showing it, the links must
 * be https to the service's own site and the photos from the hosts the app already allows (CSP in
 * next.config.ts); anything else is dropped.
 */

export type LinkedProvider = "steam" | "discord";
export const LINKED_PROVIDERS: readonly LinkedProvider[] = ["steam", "discord"];

const PAGE_HOSTS: Record<LinkedProvider, string[]> = {
  steam: ["steamcommunity.com"],
  discord: ["discord.com"],
};
const PHOTO_HOSTS = ["cdn.discordapp.com", "avatars.steamstatic.com", "avatars.akamai.steamstatic.com", "avatars.cloudflare.steamstatic.com", "steamcdn-a.akamaihd.net"];
const NAME_MAX = 100;

function httpsOn(raw: unknown, hosts: string[]): string | null {
  if (typeof raw !== "string" || raw.length > 1000) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && hosts.includes(u.hostname) && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
}

/** The part of a linked account that is shown, cleaned: name, the page on the service and its photo. */
export function cleanLinked(provider: LinkedProvider, name: unknown, url: unknown, avatarUrl: unknown): PublicProfileDTO["connections"][number] | null {
  const n = typeof name === "string" ? name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, NAME_MAX) : "";
  if (!n) return null;
  return { id: provider, name: n, url: httpsOn(url, PAGE_HOSTS[provider]), avatarUrl: httpsOn(avatarUrl, PHOTO_HOSTS) };
}

interface LinkedRow {
  provider: string;
  account_name: string;
  account_url: string | null;
  avatar_url: string | null;
}

/** The Steam and Discord someone shows, as the viewer may see them (the database leaves out the rest). */
export async function cloudLinkedAccounts(token: string, owner: string): Promise<PublicProfileDTO["connections"]> {
  const rows = await cloudRequest<LinkedRow[]>(
    `/rest/v1/linked_accounts?select=provider,account_name,account_url,avatar_url&user_id=eq.${encodeURIComponent(owner)}&shown=eq.true`,
    { token },
  ).catch(() => [] as LinkedRow[]);
  const out: PublicProfileDTO["connections"] = [];
  for (const provider of LINKED_PROVIDERS) {
    const r = rows.find((x) => x.provider === provider);
    const c = r && cleanLinked(provider, r.account_name, r.account_url, r.avatar_url);
    if (c) out.push(c);
  }
  return out;
}

/**
 * This PC's Steam and Discord, in the person's cloud profile: added or changed when linked here,
 * hidden or shown as chosen, and removed when unlinked. An account that another Miiseik profile
 * already has is left out (the database allows each account once).
 */
export async function pushLinkedAccounts(user: User, token: string, uid: string): Promise<void> {
  for (const provider of LINKED_PROVIDERS) {
    const c = getConnection(user.id, provider);
    const where = `/rest/v1/linked_accounts?user_id=eq.${encodeURIComponent(uid)}&provider=eq.${provider}`;
    const shown = cleanLinked(provider, c?.accountName, c?.accountUrl, c?.avatarUrl);
    if (!c || !shown) {
      await cloudRequest(where, { method: "DELETE", token, prefer: "return=minimal" });
      continue;
    }
    const body = {
      account_id: c.accountId.slice(0, 100),
      account_name: shown.name,
      account_url: shown.url,
      avatar_url: shown.avatarUrl,
      verified_at: new Date().toISOString(),
    };
    const updated = await cloudRequest<unknown[]>(`${where}&select=provider`, { method: "PATCH", token, body, prefer: "return=representation" });
    // «shown» goes on its own: it's the one column that versions before 0.4.6 could already change.
    if (updated?.length) {
      await cloudRequest(where, { method: "PATCH", token, body: { shown: showOnProfile(user.id, provider) }, prefer: "return=minimal" });
      continue;
    }
    try {
      await cloudRequest("/rest/v1/linked_accounts", {
        method: "POST",
        token,
        body: { user_id: uid, provider, shown: showOnProfile(user.id, provider), ...body },
        prefer: "return=minimal",
      });
    } catch (e) {
      // Already on another profile (unique per account): this one doesn't show it; nothing else to do.
      if (e instanceof CloudError && e.dbCode === "23505") {
        console.warn(`[cloud] ${provider}: la cuenta ya está vinculada a otro perfil`);
        continue;
      }
      throw e;
    }
  }
}
