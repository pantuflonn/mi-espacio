import type { NextRequest } from "next/server";
import { APP_NAME } from "@/shared/brand";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SERVICES: Record<string, string> = {
  drive: "Google Drive",
  gmail: "Gmail",
  discord: "Discord",
  steam: "Steam",
};

/** The Google account of the app (Supabase) is not a connection: it has its own words. */
const SOCIAL = "social";

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/**
 * Desktop app: the page the person's browser shows when connecting a service finishes there
 * (src/server/escritorio.ts). The app's window refreshes Conexiones (and Ajustes, for the social
 * side) when it gets the focus back.
 */
export function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const social = params.get("servicio") === SOCIAL;
  const service = SERVICES[params.get("servicio") ?? ""] ?? "El servicio";
  const error = params.get("error");
  // Entering with Google (the account of the app) has its own words: the app goes in by itself.
  const title = error ? (social ? "No se pudo entrar" : "No se pudo conectar") : social ? `Entraste a ${APP_NAME}` : `${service} quedó conectado`;
  const text = error
    ? social
      ? `${escape(error)} Volvé a ${escape(APP_NAME)} y probá de nuevo.`
      : `${escape(error)} Volvé a ${escape(APP_NAME)} y probá de nuevo desde Conexiones.`
    : social
      ? `Ya podés volver a ${escape(APP_NAME)}: entra solo y la sesión queda guardada en tu PC. Esta pestaña se puede cerrar.`
      : `Ya podés volver a ${escape(APP_NAME)}: lo vas a ver en Conexiones. Esta pestaña se puede cerrar.`;
  const html = `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · ${escape(APP_NAME)}</title>
<style>
  :root { color-scheme: light dark; --bg: #fff; --fg: #1a1a1a; --muted: #5f5f5f; --brand: #1b2a4a; --dot: #1d6b2f; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1b1b1d; --fg: #ececee; --muted: #a6a6ad; --brand: #8fa8d6; --dot: #57c776; } }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 17px/1.55 "Segoe UI", system-ui, sans-serif; }
  main { max-width: 34em; padding: 32px; }
  .marca { font: 600 22px/1 Georgia, serif; color: var(--brand); margin: 0 0 36px; }
  h1 { font: 600 34px/1.15 Georgia, serif; margin: 0 0 14px; }
  h1::before { content: ""; display: inline-block; width: 12px; height: 12px; border-radius: 50%; margin: 0 12px 4px 0; background: ${error ? "#b00020" : "var(--dot)"}; }
  p { margin: 0; color: var(--fg); }
</style>
</head>
<body>
<main>
  <p class="marca">${escape(APP_NAME)}</p>
  <h1>${escape(title)}</h1>
  <p>${text}</p>
</main>
</body>
</html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}
