import { NextResponse, type NextRequest } from "next/server";
import { socialStartUrl } from "@/server/cloud/session";
import { config } from "@/server/config";
import { HttpError, currentUser, route } from "@/server/http";
import { cleanupExpired } from "@/server/session";

export const runtime = "nodejs";

/** «Entrar con Google»: Supabase's sign-in (the desktop app's window opens it in the browser). */
export const GET = route(async (req: NextRequest) => {
  const user = currentUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", config.appUrl));
  cleanupExpired();
  try {
    return NextResponse.redirect(socialStartUrl(user, req.nextUrl.searchParams.get("returnTo") ?? "/ajustes"));
  } catch (e) {
    const url = new URL("/ajustes", config.appUrl);
    url.searchParams.set("social_error", e instanceof HttpError ? e.message : "No se pudo entrar a lo social.");
    return NextResponse.redirect(url);
  }
});
