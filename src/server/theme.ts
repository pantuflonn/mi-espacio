/** The cookie the root layout reads to render pages in the user's theme without a flash. */
export const THEME_COOKIE = "ws_theme";

/** Without a choice yet (a new install), the system's theme. */
export function themeFromCookie(value: string | undefined): "light" | "dark" | "system" {
  return value === "dark" || value === "light" ? value : "system";
}
