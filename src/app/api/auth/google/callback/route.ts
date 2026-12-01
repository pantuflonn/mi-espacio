import { NextResponse, type NextRequest } from "next/server";
import { config, loginMode } from "@/server/config";
import { consumeState, exchangeCode, fetchProfile, grantInfo, hasRequiredScope, identityFromIdToken, storeGrant, type GrantKind } from "@/server/google/oauth";
import { desktopDoneUrl, isDesktop } from "@/server/escritorio";
import { currentUser } from "@/server/http";
import { SESSION_COOKIE, createSession, signInWithIdentity } from "@/server/session";
import { storageWhere } from "@/server/storage-choice";

export const runtime = "nodejs";

function fail(reason: string, to = "/login") {
  const url = new URL(to, config.appUrl);
  url.searchParams.set("error", reason);
  return NextResponse.redirect(url);
}

/**
 * Google redirects here after each consent. Verifies state (CSRF), PKCE and, for signing in, the
 * ID token. `login` opens a session; `drive` and `gmail` connect that service to the account
 * already signed in (or to this PC's user in local mode without accounts).
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const state = params.get("state");
  const code = params.get("code");
  const pending = state ? consumeState(state) : null;
  if (!pending) {
    return isDesktop()
      ? NextResponse.redirect(new URL(desktopDoneUrl("", "La solicitud venció o no es válida."), config.appUrl))
      : fail("Solicitud vencida o inválida. Probá de nuevo.");
  }
  const isLogin = pending.kind === "login";
  const back = isLogin ? "/login" : "/conexiones";
  // Desktop app: connecting Drive or Gmail ends in the person's browser, which shows "go back to the app".
  const desktop = !isLogin && isDesktop();
  const failHere = (reason: string) => (desktop ? NextResponse.redirect(new URL(desktopDoneUrl(pending.kind, reason), config.appUrl)) : fail(reason, back));
  if (params.get("error")) return failHere(params.get("error") === "access_denied" ? "Cancelaste el permiso en Google." : `Google devolvió: ${params.get("error")}`);
  if (!code) return failHere("Google no devolvió un código de autorización.");
  try {
    const tokens = await exchangeCode(code, pending.verifier);
    if (isLogin) {
      const identity = identityFromIdToken(tokens.id_token, pending.nonce);
      const user = signInWithIdentity("google", identity);
      const session = createSession(user.id, req.headers.get("user-agent"));
      // When the documents live in Drive (Drive mode, or someone online who chose Drive): connect it
      // right after signing in (its own consent). Online, someone new chooses first, in the app.
      const target = storageWhere(user.id) === "drive" && !grantInfo(user.id, "drive").connected ? `/api/auth/google/start?kind=drive&returnTo=${encodeURIComponent(pending.returnTo)}` : pending.returnTo;
      const res = NextResponse.redirect(new URL(target, config.appUrl));
      res.cookies.set(SESSION_COOKIE, session.token, {
        httpOnly: true,
        secure: config.secureCookies,
        sameSite: "lax",
        path: "/",
        expires: new Date(session.expiresAt),
      });
      return res;
    }
    const kind = pending.kind as GrantKind;
    if (kind !== "drive" && kind !== "gmail") return failHere("Solicitud inválida.");
    if (!hasRequiredScope(kind, tokens.scope)) {
      return failHere(kind === "drive" ? "Falta el permiso de Google Drive: marcá la casilla de Drive al conceder el acceso." : "Falta el permiso para enviar correos con Gmail.");
    }
    const user = currentUser(req);
    if (!user || user.id !== pending.userId) return failHere(loginMode() === "google" ? "La sesión cambió mientras conectabas el servicio." : "Solicitud inválida.");
    const account = tokens.id_token ? identityFromIdToken(tokens.id_token, pending.nonce).email : (await fetchProfile(tokens.access_token)).email;
    storeGrant(user.id, kind, tokens, account);
    const done = desktop ? desktopDoneUrl(kind) : pending.returnTo === "/" ? `/conexiones?conectado=${kind}` : pending.returnTo;
    return NextResponse.redirect(new URL(done, config.appUrl));
  } catch (e) {
    console.error("[oauth callback]", e);
    return failHere(e instanceof Error ? e.message : "No se pudo completar la conexión con Google.");
  }
}
