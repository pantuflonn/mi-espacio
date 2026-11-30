import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/server/config";
import { startUrl } from "@/server/connections/registry";
import { HttpError, currentUser, route, type IdParams } from "@/server/http";
import { cleanupExpired } from "@/server/session";

export const runtime = "nodejs";

/** «Conectar»: goes to the service's own sign-in or consent screen. */
export const GET = route(async (req: NextRequest, { params }: IdParams) => {
  const user = currentUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", config.appUrl));
  cleanupExpired();
  try {
    return NextResponse.redirect(startUrl(user, (await params).id, req.nextUrl.searchParams.get("returnTo") ?? "/"));
  } catch (e) {
    const url = new URL("/conexiones", config.appUrl);
    url.searchParams.set("error", e instanceof HttpError ? e.message : "No se pudo iniciar la conexión.");
    return NextResponse.redirect(url);
  }
});
