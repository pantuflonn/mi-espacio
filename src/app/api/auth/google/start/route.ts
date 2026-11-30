import { NextResponse, type NextRequest } from "next/server";
import { config, configProblems, googleConfigured, loginMode } from "@/server/config";
import { authorizationUrl, type ConsentKind } from "@/server/google/oauth";
import { HttpError, currentUser, route } from "@/server/http";
import { cleanupExpired } from "@/server/session";

export const runtime = "nodejs";

/**
 * Starts one of Google's consent screens: `kind=login` signs in («Continuar con Google»),
 * `kind=drive` and `kind=gmail` connect those services to the account (from Conexiones).
 */
export const GET = route(async (req: NextRequest) => {
  const problems = configProblems();
  if (problems.length) throw new HttpError(500, "misconfigured", problems.join(" "));
  if (!googleConfigured()) throw new HttpError(409, "google_unconfigured", "Google todavía no está configurado en esta instalación (ver docs/GOOGLE_SETUP.md).");
  cleanupExpired();
  const raw = req.nextUrl.searchParams.get("kind");
  const kind: ConsentKind = raw === "gmail" ? "gmail" : raw === "drive" ? "drive" : "login";
  const returnTo = req.nextUrl.searchParams.get("returnTo") ?? undefined;
  if (kind === "login") {
    if (loginMode() !== "google") return NextResponse.redirect(new URL("/", config.appUrl));
    return NextResponse.redirect(authorizationUrl("login", null, undefined, returnTo));
  }
  const user = currentUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", config.appUrl));
  const hint = user.email.endsWith("@localhost") ? undefined : user.email;
  return NextResponse.redirect(authorizationUrl(kind, user.id, hint, returnTo));
});
