import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/server/config";
import { callback } from "@/server/connections/registry";
import { desktopDoneUrl, isDesktop } from "@/server/escritorio";
import { HttpError, currentUser, type IdParams } from "@/server/http";
import { cloudPeople, pushCloudProfileOrLater } from "@/server/cloud/people";

export const runtime = "nodejs";

/**
 * The service sends the person back here; the result shows on the Conexiones page. In the desktop
 * app this happens in the person's browser, which shows "go back to the app" instead.
 */
export async function GET(req: NextRequest, { params }: IdParams) {
  const user = currentUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", config.appUrl));
  const id = (await params).id;
  try {
    const done = await callback(user, id, req.nextUrl.searchParams);
    // Steam or Discord just linked: on the profile for the others too (0.4.6), without making the browser wait.
    if ((id === "steam" || id === "discord") && cloudPeople(user)) void pushCloudProfileOrLater(user);
    return NextResponse.redirect(new URL(isDesktop() ? desktopDoneUrl(id) : done, config.appUrl));
  } catch (e) {
    if (!(e instanceof HttpError)) console.error("[connections callback]", e);
    const message = e instanceof HttpError ? e.message : "No se pudo completar la conexión.";
    if (isDesktop()) return NextResponse.redirect(new URL(desktopDoneUrl(id, message), config.appUrl));
    const url = new URL("/conexiones", config.appUrl);
    url.searchParams.set("error", message);
    return NextResponse.redirect(url);
  }
}
