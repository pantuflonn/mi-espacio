import { HttpError } from "../http";
import { cloudKey, cloudUrl } from "./config";

export const OFFLINE = "No se pudo conectar con lo social. Revisá la conexión a internet y probá de nuevo.";

export interface CloudRequest {
  method?: string;
  /** The person's Supabase session token; without it the request goes as «anon». */
  token?: string | null;
  body?: unknown;
  /** PostgREST's Prefer header (return=minimal, resolution=ignore-duplicates…). */
  prefer?: string;
  timeoutMs?: number;
}

/** A Supabase error: Auth's ({error, error_description} or {msg, error_code}) or PostgREST's ({code, message}). */
export class CloudError extends HttpError {
  constructor(
    status: number,
    code: string,
    message: string,
    /** Postgres' code (23505 duplicate, 23514 check, 42501 permission, P0001 a limit…) or Auth's. */
    public dbCode: string | null,
  ) {
    super(status, code, message);
  }
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function cloudError(status: number, data: unknown): CloudError {
  const d = (data ?? {}) as Record<string, unknown>;
  const dbCode = typeof d.code === "string" ? d.code : typeof d.error_code === "string" ? d.error_code : typeof d.error === "string" ? d.error : null;
  const detail = [d.message, d.msg, d.error_description].find((x): x is string => typeof x === "string" && x.length > 0) ?? null;
  if (status === 401 || dbCode === "PGRST301" || dbCode === "PGRST303" || dbCode === "bad_jwt") {
    return new CloudError(401, "cloud_reauth", "La sesión de tu cuenta venció. Volvé a entrar con Google desde Ajustes › Cuenta.", dbCode);
  }
  // The database's own limits and notices (raise exception … P0001) are already in Spanish.
  if (dbCode === "P0001" && detail) return new CloudError(409, "cloud_limit", detail, dbCode);
  if (dbCode === "42501" || status === 403) return new CloudError(403, "cloud_forbidden", "Lo social no permite hacer eso.", dbCode);
  if (status === 429) return new CloudError(429, "cloud_busy", "Lo social está recibiendo demasiados pedidos. Probá en un rato.", dbCode);
  if (status >= 500) return new CloudError(503, "cloud_unavailable", "Lo social no responde en este momento. Probá en un rato.", dbCode);
  return new CloudError(status === 404 ? 404 : 400, "cloud_error", detail ? `Lo social respondió: ${detail}` : `Lo social respondió ${status}.`, dbCode);
}

/** A request to Supabase (Auth or the Data API), with the public key and, if given, the person's session. */
export async function cloudRequest<T>(path: string, init: CloudRequest = {}): Promise<T> {
  const headers: Record<string, string> = { apikey: cloudKey(), Accept: "application/json" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  if (init.prefer) headers.Prefer = init.prefer;
  const res = await fetch(`${cloudUrl()}${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
  }).catch(() => null);
  if (!res) throw new CloudError(503, "cloud_unreachable", OFFLINE, null);
  const text = await res.text().catch(() => "");
  const data = text ? parse(text) : null;
  if (!res.ok) throw cloudError(res.status, data);
  return data as T;
}
