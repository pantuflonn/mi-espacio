import type { NextRequest } from "next/server";
import { requireUser, route } from "@/server/http";
import { openPcFolder } from "@/server/pc-folder";

export const runtime = "nodejs";

/** Opens Documentos › Miiseik documentos › <account> in the File Explorer (desktop app). */
export const POST = route(async (req: NextRequest) => {
  await openPcFolder(requireUser(req));
  return new Response(null, { status: 204 });
});
