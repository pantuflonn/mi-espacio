import { NextResponse, type NextRequest } from "next/server";
import { mustSignIn } from "@/server/cloud/gate";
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
    const message = e instanceof HttpError ? e.message : "No se pudo entrar con Google.";
    // Before entering, the entrance shows the problem; after, Ajustes › Cuenta.
    const url = new URL(mustSignIn(user.id) ? "/entrar" : "/ajustes", config.appUrl);
    url.searchParams.set(mustSignIn(user.id) ? "error" : "social_error", message);
    return NextResponse.redirect(url);
  }
});
