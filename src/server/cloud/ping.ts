import { db } from "../db";
import { appVersion, cloudEnabled } from "./config";
import { cloudRequest } from "./request";

const EVERY = 12 * 60 * 60 * 1000;
let inFlight: Promise<void> | null = null;

function setting(key: string): string | null {
  const row = db().prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

function setSetting(key: string, value: string) {
  db().prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)").run(key, value);
}

/** -1, 0 or 1, comparing dotted version numbers (0.10.0 is newer than 0.9.3). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Reads the app's settings in the cloud, at most twice a day: the minimum version (a change in
 * Supabase that older apps can't follow asks them to update), and it is activity, so the free
 * project isn't paused while people use the app. Without internet it just waits for next time.
 */
export function cloudPing(force = false): Promise<void> {
  if (!cloudEnabled()) return Promise.resolve();
  if (!force && Date.now() - Number(setting("cloud.pinged_at") ?? 0) < EVERY) return Promise.resolve();
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      const rows = await cloudRequest<{ key: string; value: unknown }[]>("/rest/v1/app_config?select=key,value", { timeoutMs: 8_000 });
      const min = rows.find((r) => r.key === "min_app_version")?.value;
      if (typeof min === "string") setSetting("cloud.min_version", min);
      setSetting("cloud.pinged_at", String(Date.now()));
    } catch {
      /* offline or paused: next time */
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** Whether this app is older than the minimum the cloud asks for (then the social side waits for the update). */
export function updateNotice(): { required: boolean; minVersion: string | null; version: string | null } {
  const version = appVersion();
  const minVersion = setting("cloud.min_version");
  return { required: !!version && !!minVersion && compareVersions(version, minVersion) < 0, minVersion, version };
}
