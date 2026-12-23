import type { NextConfig } from "next";

// Static security headers for every response (FND-013). The Content-Security-Policy is set
// per request in src/proxy.ts because it carries a nonce.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
  },
];

const config: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  reactStrictMode: true,
  // No image optimisation service: assets are served by our own authenticated routes later.
  images: { unoptimized: true },
  // pdfjs-dist (research text, ADR-123) is loaded at run time with its in-thread worker; pdfkit and
  // fontkit (PDF export, ADR-146) read files next to their own code.
  serverExternalPackages: [
    "pino",
    "pg",
    "@prisma/adapter-pg",
    "sharp",
    "pdfjs-dist",
    "pdfkit",
    "fontkit",
  ],
  // sharp's native addon loads libvips through the operating system, which file tracing
  // cannot see. Ship the platform packages (@img/sharp-<platform>, @img/sharp-libvips-*)
  // whole, or cover uploads fail in the standalone server and the container image.
  outputFileTracingIncludes: {
    // Also the research extractor's worker module and character maps (read from disk, never
    // fetched); the job worker runs from instrumentation, outside any one route.
    "/**": [
      "./node_modules/.pnpm/@img+sharp*/**/*",
      "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.mjs",
      "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs",
      "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/cmaps/**/*",
      "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/package.json",
    ],
  },
  // Stored files are read at run time from ASSET_ROOT by computed paths, which file tracing
  // would otherwise match against the local data folders and copy into the build. Never ship
  // stored files or backups with the server.
  outputFileTracingExcludes: {
    "/**": ["./data/**/*", "./backups/**/*"],
  },
  // Don't let `next dev` write AGENTS.md: CLAUDE.md and docs/ are this project's agent
  // instructions, and upgrades only happen through a recorded decision.
  agentRules: false,
  experimental: { agentUpgrade: false },
  headers() {
    return Promise.resolve([
      { source: "/:path*", headers: securityHeaders },
      // JSON API responses never need to load anything.
      {
        source: "/api/:path*",
        headers: [
          { key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" },
        ],
      },
    ]);
  },
};

export default config;
