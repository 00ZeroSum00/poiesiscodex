import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LABEL_COLORS } from "@/shared/schemas/structure.ts";
import { SAVE_STATE_COPY, type SaveState } from "@/shared/ui/save-state.ts";

// Token contrast guard (DESIGN §3, UI-001/UI-010): parses src/styles/tokens.css and checks
// WCAG 2.x contrast ratios, so a future palette edit cannot silently break legibility.

const css = readFileSync("src/styles/tokens.css", "utf8");

function block(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) throw new Error(`selector ${selector} not found`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const tokens: Record<string, string> = {};
  for (const match of css.slice(open + 1, close).matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})/gi)) {
    const [, name, value] = match;
    if (name && value) tokens[name] = value;
  }
  return tokens;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) =>
    c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
  ) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const themes = {
  light: block('[data-theme="light"]'),
  dark: block('[data-theme="dark"] {'),
  systemDark: block('[data-theme="system"]'),
};

describe.each(Object.entries(themes))("%s theme tokens", (_name, t) => {
  const get = (name: string): string => {
    const value = t[name];
    if (!value) throw new Error(`missing token --${name}`);
    return value;
  };

  it("body text on page and panels is at least 7:1", () => {
    for (const bg of ["paper", "surface"])
      expect(contrast(get("ink"), get(bg))).toBeGreaterThanOrEqual(7);
  });

  it("secondary text, accent and status colours are at least 4.5:1 on the page", () => {
    for (const fg of ["ink-muted", "accent", "ok", "warn", "danger", "info"]) {
      expect(contrast(get(fg), get("paper")), fg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("muted text stays legible on panels and wells (≥ 4.5:1 on surface)", () => {
    expect(contrast(get("ink-muted"), get("surface"))).toBeGreaterThanOrEqual(4.5);
  });

  it("text on primary buttons is at least 4.5:1", () => {
    expect(contrast(get("on-accent"), get("accent"))).toBeGreaterThanOrEqual(4.5);
  });

  it("story label swatches are at least 3:1 against page, panels and wells", () => {
    for (const color of LABEL_COLORS) {
      for (const bg of ["paper", "surface", "sunken"]) {
        expect(
          contrast(get(`label-${color}`), get(bg)),
          `${color} on ${bg}`,
        ).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it("text on gradient primary buttons is at least 4.5:1 on every stop (ADR-049)", () => {
    for (const stop of ["primary-from", "primary-via", "primary-to"]) {
      expect(contrast(get("on-accent"), get(stop)), stop).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("selected rows keep body text at 7:1 and links/status legible on panels", () => {
    expect(contrast(get("ink"), get("accent-wash"))).toBeGreaterThanOrEqual(7);
    for (const fg of ["accent", "ok", "warn", "danger", "info"]) {
      expect(contrast(get(fg), get("surface")), fg).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("the edge of a field is at least 3:1 against page and panels", () => {
    for (const bg of ["paper", "surface"]) {
      expect(contrast(get("control-rule"), get(bg)), bg).toBeGreaterThanOrEqual(3);
    }
  });

  it("the focus ring (accent) is at least 3:1 against page and panels", () => {
    for (const bg of ["paper", "surface", "sunken"]) {
      expect(contrast(get("accent"), get(bg))).toBeGreaterThanOrEqual(3);
    }
  });
});

it("system-dark tokens match the explicit dark theme", () => {
  expect(themes.systemDark).toEqual(themes.dark);
});

it("the contrast helper matches known WCAG values", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
});

describe("save indicator copy (DESIGN §6)", () => {
  it("never claims Saved except for the acknowledged state, and every state has a tone", () => {
    for (const [state, copy] of Object.entries(SAVE_STATE_COPY) as [
      SaveState,
      (typeof SAVE_STATE_COPY)[SaveState],
    ][]) {
      if (state !== "saved") expect(copy.label).not.toBe("Saved");
      expect(["neutral", "ok", "warn", "danger"]).toContain(copy.tone);
    }
    expect(SAVE_STATE_COPY.saved.label).toBe("Saved");
    expect(SAVE_STATE_COPY.offline.label).toBe("Offline — kept on this device");
  });
});
