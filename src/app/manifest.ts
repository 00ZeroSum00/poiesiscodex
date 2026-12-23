import type { MetadataRoute } from "next";
import { THEME_COLORS } from "@/shared/ui/theme-colors.ts";

// Lets Edge and Chrome install PoiesisCodex as an app with its own window and icon (UI-015,
// ADR-152). No service worker on purpose: nothing is cached, so an upgrade can't leave an old
// version running. The file is readable without signing in and says nothing about the author.

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "PoiesisCodex",
    short_name: "PoiesisCodex",
    description: "Private, self-hosted novel writing.",
    lang: "en",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: THEME_COLORS.dark,
    theme_color: THEME_COLORS.dark,
    icons: [
      { src: "/brand/app-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/brand/app-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      {
        src: "/brand/app-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}
