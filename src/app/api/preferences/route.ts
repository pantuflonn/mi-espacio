import type { NextRequest } from "next/server";
import { badRequest, json, readJson, requireUser, route } from "@/server/http";
import { setProfileTopbarClear, setSidebarAutoHide, setTheme } from "@/server/profile";
import { THEME_COOKIE } from "@/server/theme";

export const runtime = "nodejs";

/**
 * `{ theme?: "light" | "dark" | "system", sidebarAutoHide?: boolean, profileTopbarClear?: boolean }` (any of them).
 * The theme is also kept in a cookie so pages render in it at once. `sidebarAutoHide` is from the
 * sidebar the app no longer has (2-dic): still accepted so older versions keep working.
 */
export const PUT = route(async (req: NextRequest) => {
  const user = requireUser(req);
  const body = await readJson<{ theme?: unknown; sidebarAutoHide?: unknown; profileTopbarClear?: unknown }>(req);
  if (body.theme === undefined && body.sidebarAutoHide === undefined && body.profileTopbarClear === undefined) throw badRequest("No hay nada para guardar");
  const out: { theme?: string; sidebarAutoHide?: boolean; profileTopbarClear?: boolean } = {};
  if (body.sidebarAutoHide !== undefined) out.sidebarAutoHide = setSidebarAutoHide(user, body.sidebarAutoHide);
  if (body.profileTopbarClear !== undefined) out.profileTopbarClear = setProfileTopbarClear(user, body.profileTopbarClear);
  if (body.theme !== undefined) out.theme = setTheme(user, body.theme);
  const res = json(out);
  if (out.theme) res.cookies.set(THEME_COOKIE, out.theme, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 * 5 });
  return res;
});
