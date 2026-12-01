/**
 * The desktop app (Electron, escritorio/main.js) runs this same server on the person's PC and shows
 * it in its own window. Connecting Google Drive, Gmail, Discord or Steam opens in the person's own
 * browser (Google doesn't allow signing in inside apps), so when the service sends them back, the
 * browser shows a short "done, go back to the app" page instead of a second copy of the app.
 */
export function isDesktop(): boolean {
  return process.env.MI_ESPACIO_ESCRITORIO === "1";
}

/** Where a connection that finished in the browser sends the person, in the desktop app. */
export function desktopDoneUrl(service: string, error?: string): string {
  const params = new URLSearchParams({ servicio: service });
  if (error) params.set("error", error);
  return `/api/escritorio/listo?${params}`;
}
