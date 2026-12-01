import localFont from "next/font/local";

/**
 * The app's two typefaces, served by the app itself (no Google Fonts, nothing downloaded at run time):
 * Source Sans 3 for the interface and Source Serif 4 for the name and the titles. Both are Adobe's,
 * under the SIL Open Font License (see fonts/OFL-*.txt). The files are cut down to the Latin letters
 * (Spanish and the rest of Western Europe); any other character falls back to the system's fonts.
 */
export const sourceSans = localFont({
  src: [
    { path: "./fonts/SourceSans3-Regular.woff", weight: "400", style: "normal" },
    { path: "./fonts/SourceSans3-It.woff", weight: "400", style: "italic" },
    { path: "./fonts/SourceSans3-Semibold.woff", weight: "600", style: "normal" },
    { path: "./fonts/SourceSans3-Bold.woff", weight: "700", style: "normal" },
  ],
  variable: "--font-sans",
  display: "swap",
  fallback: ["system-ui", "Segoe UI", "Roboto", "sans-serif"],
});

export const sourceSerif = localFont({
  src: [
    { path: "./fonts/SourceSerif4-Regular.woff", weight: "400", style: "normal" },
    { path: "./fonts/SourceSerif4-Semibold.woff", weight: "600", style: "normal" },
  ],
  variable: "--font-serif",
  display: "swap",
  fallback: ["Georgia", "Times New Roman", "serif"],
});
