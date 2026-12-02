/** Types of the Worker (src/index.js), for the tests that import it. */
export const MAX_BYTES: number;
export function verifyToken(token: string | null | undefined, env: { SUPABASE_URL: string }): Promise<Record<string, unknown> | null>;
declare const worker: { fetch(request: Request, env: Record<string, unknown>): Promise<Response> };
export default worker;
