import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest.ts";
import { THEME_COLORS } from "@/shared/ui/theme-colors.ts";

// The window of the installed app is drawn by the browser, which can't read our tokens (UI-015).
describe("window colours", () => {
  it("are the top bar's colours", () => {
    const css = readFileSync("src/styles/tokens.css", "utf8");
    for (const theme of ["light", "dark"] as const) {
      const block = css.slice(css.indexOf(`[data-theme="${theme}"] {`));
      expect(/--surface: (#[0-9a-f]{6})/.exec(block)?.[1]).toBe(THEME_COLORS[theme]);
    }
  });

  it("are used by the manifest, which says nothing about the author", () => {
    expect(manifest()).toMatchObject({ theme_color: THEME_COLORS.dark, start_url: "/" });
  });
});
