import type { MetadataRoute } from "next";
import { APP_DESCRIPTION, APP_NAME } from "@/shared/brand";

/**
 * Lets the browser treat the app as a program: its own window with the app's name, without tabs or
 * address bar (scripts/launch.mjs opens it that way; Brave, Chrome and Edge also offer «Instalar»).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: APP_NAME,
    short_name: APP_NAME,
    description: APP_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#1b2a4a",
    icons: [
      { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
