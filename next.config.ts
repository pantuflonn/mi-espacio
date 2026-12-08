import type { NextConfig } from "next";

const isProd = process.env.NODE_ENV === "production";

// Content Security Policy. WordCraft's page loads its module with an inline script and compiles
// WebAssembly, hence 'unsafe-inline' and 'wasm-unsafe-eval'. Everything else stays on this origin.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'" + (isProd ? "" : " 'unsafe-eval'"),
  "style-src 'self' 'unsafe-inline'",
  // Profile photos: Google accounts, and the avatars of linked Discord and Steam accounts.
  "img-src 'self' blob: data: https://lh3.googleusercontent.com https://cdn.discordapp.com https://avatars.steamstatic.com https://avatars.akamai.steamstatic.com https://avatars.cloudflare.steamstatic.com https://steamcdn-a.akamaihd.net",
  "font-src 'self' data:",
  // Videos of the banner and the background: served by this origin, and looked at (length, size)
  // from a blob: URL when one is chosen, before it is sent.
  "media-src 'self' blob:",
  "connect-src 'self'" + (isProd ? "" : " ws: wss:"),
  "frame-src 'self' blob:",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://accounts.google.com",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(isProd ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // NEXT_DIST_DIR: build a test copy in another folder while the everyday app keeps running from .next.
  ...(process.env.NEXT_DIST_DIR ? { distDir: process.env.NEXT_DIST_DIR } : {}),
  // The desktop app (scripts/escritorio.mjs) ships the server on its own: a minimal server.js with
  // only the files it needs, run by Electron. The everyday `next start` build stays as it is.
  ...(process.env.MI_ESPACIO_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // The editor's files carry a content hash in their names: cache them for good.
      { source: "/wordcraft/:file*.wasm", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }, { key: "Content-Type", value: "application/wasm" }] },
      { source: "/wordcraft/:file*.js", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/wordcraft/index.html", headers: [{ key: "Cache-Control", value: "no-cache" }] },
      // The reading view's WordCraft (official build, scripts/install-reader.mjs): the same rules.
      { source: "/wordcraft-lector/:file*.wasm", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }, { key: "Content-Type", value: "application/wasm" }] },
      { source: "/wordcraft-lector/:file*.js", headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }] },
      { source: "/wordcraft-lector/index.html", headers: [{ key: "Cache-Control", value: "no-cache" }] },
    ];
  },
};

export default nextConfig;
