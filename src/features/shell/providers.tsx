"use client";

import type { ReactNode } from "react";
import { ToastProvider } from "@/components/ui/toast.tsx";
import { TooltipProvider } from "@/components/ui/tooltip.tsx";
import { ThemeProvider } from "@/features/theme/theme-provider.tsx";
import type { Preferences } from "@/shared/schemas/preferences.ts";

export function Providers({
  preferences,
  children,
}: {
  preferences: Preferences | null;
  children: ReactNode;
}) {
  // The root layout persists across client navigations; after signing in or out it is
  // refreshed with new preferences. Remount the provider then, so it never keeps the
  // signed-out (null) state while a user is signed in.
  return (
    <ThemeProvider key={preferences === null ? "signed-out" : "signed-in"} initial={preferences}>
      <TooltipProvider>
        <ToastProvider>{children}</ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
