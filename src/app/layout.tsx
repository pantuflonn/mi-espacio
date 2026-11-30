import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { THEME_COOKIE, themeFromCookie } from "@/server/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: "Mi espacio",
  description: "Espacio de trabajo y archivo digital personal",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = themeFromCookie((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="es" data-theme-pref={theme}>
      <body>{children}</body>
    </html>
  );
}
