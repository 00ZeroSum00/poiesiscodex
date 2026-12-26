import "@fontsource-variable/atkinson-hyperlegible-next";
import "@fontsource-variable/literata";
import "./globals.css";
import type { Metadata, Viewport } from "next";
import { unstable_rethrow } from "next/navigation";
import { cache, type ReactNode } from "react";
import { Providers } from "@/features/shell/providers.tsx";
import { currentActor } from "@/server/auth/page-session.ts";
import { db } from "@/server/db/client.ts";
import { edition } from "@/server/env.ts";
import { logger } from "@/server/logging/logger.ts";
import { getPreferences } from "@/server/services/preferences/preferences.ts";
import type { Preferences } from "@/shared/schemas/preferences.ts";
import { THEME_COLORS } from "@/shared/ui/theme-colors.ts";

export const metadata: Metadata = {
  title: { default: "PoiesisCodex", template: "%s · PoiesisCodex" },
  description: "Private, self-hosted novel writing.",
  robots: { index: false, follow: false },
};

/** The window of the installed app, and the browser's bar on a phone, follow the theme. */
export async function generateViewport(): Promise<Viewport> {
  const theme = (await loadPreferences())?.theme ?? "dark";
  return {
    width: "device-width",
    initialScale: 1,
    themeColor:
      theme === "system"
        ? [
            { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
            { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
          ]
        : THEME_COLORS[theme],
  };
}

const loadPreferences = cache(async (): Promise<Preferences | null> => {
  try {
    const actor = await currentActor();
    return actor ? await getPreferences(db, actor) : null;
  } catch (error) {
    // Let Next's own control-flow signals (dynamic rendering, redirects) through.
    unstable_rethrow(error);
    // Still render (e.g. the sign-in page or an error page) if the database is unavailable.
    logger.warn({ err: error }, "could not load preferences for layout");
    return null;
  }
});

export default async function RootLayout({ children }: { children: ReactNode }) {
  const preferences = await loadPreferences();
  return (
    <html lang="en" data-theme={preferences?.theme ?? "dark"}>
      <body className="bg-paper text-ink antialiased">
        <Providers preferences={preferences} edition={edition()}>
          {children}
        </Providers>
      </body>
    </html>
  );
}
