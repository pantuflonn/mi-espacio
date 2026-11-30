import type { NextRequest } from "next/server";
import { badRequest, json, readJson, requireUser, route } from "@/server/http";
import { setSidebarAutoHide, setTheme } from "@/server/profile";
import { THEME_COOKIE } from "@/server/theme";

export const runtime = "nodejs";

/**
 * `{ theme?: "light" | "dark" | "system", sidebarAutoHide?: boolean }` (one or both).
 * The theme is also kept in a cookie so pages render in it at once.
 */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ theme?: unknown; sidebarAutoHide?: unknown }>(req);
  if (body.theme === undefined && body.sidebarAutoHide === undefined) throw badRequest("No hay nada para guardar");
  const out: { theme?: string; sidebarAutoHide?: boolean } = {};
  if (body.sidebarAutoHide !== undefined) out.sidebarAutoHide = setSidebarAutoHide(user, body.sidebarAutoHide);
  if (body.theme !== undefined) out.theme = setTheme(user, body.theme);
  const res = json(out);
  if (out.theme) res.cookies.set(THEME_COOKIE, out.theme, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 * 5 });
  return res;
});
