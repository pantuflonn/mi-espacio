import { config } from "@/server/config";
import { db } from "@/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness check for scripts/server.mjs: the server answers and its database opens. */
export async function GET() {
  db().prepare("SELECT 1").get();
  return Response.json({ ok: true, app: "mi-espacio", storageMode: config.storageMode, pid: process.pid }, { headers: { "Cache-Control": "no-store" } });
}
