import { NextResponse, type NextRequest } from "next/server";
import { config } from "@/server/config";
import { callback } from "@/server/connections/registry";
import { HttpError, currentUser, type IdParams } from "@/server/http";

export const runtime = "nodejs";

/** The service sends the person back here; the result shows on the Conexiones page. */
export async function GET(req: NextRequest, { params }: IdParams) {
  const user = currentUser(req);
  if (!user) return NextResponse.redirect(new URL("/login", config.appUrl));
  try {
    return NextResponse.redirect(new URL(await callback(user, (await params).id, req.nextUrl.searchParams), config.appUrl));
  } catch (e) {
    if (!(e instanceof HttpError)) console.error("[connections callback]", e);
    const url = new URL("/conexiones", config.appUrl);
    url.searchParams.set("error", e instanceof HttpError ? e.message : "No se pudo completar la conexión.");
    return NextResponse.redirect(url);
  }
}
