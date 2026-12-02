import { isDesktop } from "../escritorio";

/**
 * The desktop app's social side lives in the cloud, shared by every installation: accounts,
 * profiles, follows and what each person publishes in Supabase (the copies, in Cloudflare R2).
 * Documents stay on each PC. Only Supabase's public key travels with the app: every table is
 * protected by Row Level Security (supabase/migrations).
 *
 * Variables (for tests or another project): SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and
 * SOCIAL_CLOUD (on: also outside the desktop app; off: turned off).
 */

export function cloudUrl(): string {
  return (process.env.SUPABASE_URL || "https://tarunhdwdzukneohjfcb.supabase.co").replace(/\/+$/, "");
}

export function cloudKey(): string {
  return process.env.SUPABASE_PUBLISHABLE_KEY || "sb_publishable_0KtnDL78cRr3W2O43nd4FQ_I8gyAAmW";
}

export function cloudEnabled(): boolean {
  const v = process.env.SOCIAL_CLOUD;
  if (v === "off") return false;
  return v === "on" || isDesktop();
}

/**
 * Entering with Google is required to use the app (decision of 2-dic): the first time, the app
 * shows only «Entrar con Google»; after that the session stays on this PC (it survives closing the
 * app and restarting the PC, and works offline) until the person closes it. SOCIAL_LOGIN=optional
 * turns it back into the optional «Lo social» of Ajustes (tests, or a PC without internet).
 */
export function cloudLoginRequired(): boolean {
  return cloudEnabled() && process.env.SOCIAL_LOGIN !== "optional";
}

/** The desktop app's version (escritorio/main.js passes it), or null outside it. */
export function appVersion(): string | null {
  return process.env.MI_ESPACIO_VERSION || null;
}
