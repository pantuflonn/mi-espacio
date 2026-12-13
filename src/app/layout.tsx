import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import { THEME_COOKIE, themeFromCookie } from "@/server/theme";
import { APP_DESCRIPTION, APP_NAME } from "@/shared/brand";
import { ScrollbarReveal } from "@/client/components/ScrollbarReveal";
import { sourceSans, sourceSerif } from "./fonts";
import "./globals.css";

export const metadata: Metadata = {
  title: APP_NAME,
  description: APP_DESCRIPTION,
  applicationName: APP_NAME,
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // The window's color (the title bar of the installed app, the browser bar on phones).
  themeColor: "#1b2a4a",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = themeFromCookie((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="es" data-theme-pref={theme} className={`${sourceSans.variable} ${sourceSerif.variable}`}>
      <body>
        {children}
        <ScrollbarReveal />
      </body>
    </html>
  );
}
