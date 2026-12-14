/** Types of the Worker (src/index.js), for the tests that import it. */
export const MAX_BYTES: number;
export const MAX_DOC_BYTES: number;
export function parseKey(key: string): { owner: string; kind: "perfil" | "doc" | "portada"; hash: string; ext: string; replaces: string | null; max: number; type: string } | null;
export function looksLikeVideo(head: Uint8Array, ext: string): boolean;
export function verifyToken(token: string | null | undefined, env: { SUPABASE_URL: string }): Promise<Record<string, unknown> | null>;
export function despertar(env: { SUPABASE_URL: string; SUPABASE_KEY: string }): Promise<{ ok: boolean; status: number; respuesta: string }>;
declare const worker: {
  fetch(request: Request, env: Record<string, unknown>): Promise<Response>;
  scheduled(event: unknown, env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void>;
};
export default worker;
