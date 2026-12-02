import { NextResponse, type NextRequest } from "next/server";
import { finishSocialLogin } from "@/server/cloud/session";
import { config } from "@/server/config";
import { desktopDoneUrl, isDesktop } from "@/server/escritorio";
import { HttpError, currentUser } from "@/server/http";

export const runtime = "nodejs";

/**
 * Supabase sends the person back here after Google. In the desktop app this happens in their
 * browser, which then shows "go back to the app"; the app's Ajustes refreshes when it gets the
 * focus back.
 */
export async function GET(req: NextRequest) {
  const user = currentUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", config.appUrl));
  try {
    const back = await finishSocialLogin(user, req.nextUrl.searchParams);
    return NextResponse.redirect(new URL(isDesktop() ? desktopDoneUrl("social") : back, config.appUrl));
  } catch (e) {
    if (!(e instanceof HttpError)) console.error("[social callback]", e);
    const message = e instanceof HttpError ? e.message : "No se pudo entrar a lo social.";
    if (isDesktop()) return NextResponse.redirect(new URL(desktopDoneUrl("social", message), config.appUrl));
    const url = new URL("/ajustes", config.appUrl);
    url.searchParams.set("social_error", message);
    return NextResponse.redirect(url);
  }
}
