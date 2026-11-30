import type { MetadataRoute } from "next";

/**
 * Lets the browser treat the app as a program: its own window with the app's name, without tabs or
 * address bar (scripts/launch.mjs opens it that way; Brave, Chrome and Edge also offer «Instalar»).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Mi espacio",
    short_name: "Mi espacio",
    description: "Espacio de trabajo y archivo digital personal",
    start_url: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#ffffff",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
