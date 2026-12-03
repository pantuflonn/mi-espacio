"use client";

/** Small fetch wrapper for the app's API: JSON in/out, errors as ApiError. */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
  /** Network down, server or Drive unavailable: worth retrying later. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...rest } = init;
  const headers = new Headers(rest.headers);
  let body = rest.body;
  if (json !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(json);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...rest, headers, body, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "network", "Sin conexión con el servidor");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (res.status === 401 && data.error === "unauthenticated" && typeof window !== "undefined" && !path.includes("/content")) {
      window.location.href = `/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`;
    }
    // The desktop app without its Google account (closed from another window): back to the entrance.
    if (res.status === 401 && data.error === "signin_required" && typeof window !== "undefined" && window.location.pathname !== "/entrar") {
      window.location.href = "/entrar";
    }
    // Ajustes › Seguridad › PIN: the app was opened and the PIN wasn't typed yet.
    if (res.status === 423 && data.error === "pin_locked" && typeof window !== "undefined" && window.location.pathname !== "/bloqueo") {
      window.location.href = "/bloqueo";
    }
    throw new ApiError(res.status, String(data.error ?? "error"), String(data.message ?? `Error ${res.status}`), data);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return "Error inesperado";
}

export function formatDate(ms: number | null | undefined): string {
  if (!ms) return "";
  const d = new Date(ms);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay
    ? `hoy ${d.toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" })}`
    : d.toLocaleDateString("es-AR", { day: "numeric", month: "short", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
