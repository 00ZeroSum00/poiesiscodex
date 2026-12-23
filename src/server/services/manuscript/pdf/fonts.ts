import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { create, type Font } from "fontkit";
import { OutlineSubset } from "@/server/services/manuscript/pdf/outline-font.ts";

// The app's own fonts for PDF export (ADR-146). Each family comes as one file per group of
// scripts, so the file is chosen letter by letter. Letters no file has are drawn as an empty
// box and noted, so the author can be told.

export type FontFamily = "literata" | "source-serif-4";
export interface FontStyle {
  bold: boolean;
  italic: boolean;
}

const COMMON = ["latin", "latin-ext", "cyrillic", "cyrillic-ext", "greek", "vietnamese"];
/** The script files each family comes in, in the order they are tried. */
export const SCRIPTS: Record<FontFamily, string[]> = {
  literata: [...COMMON, "greek-ext"],
  "source-serif-4": COMMON,
};

/** In the standalone build scripts/prepare-standalone.ts puts the files in the same place. */
export function fontFile(family: FontFamily, script: string, italic: boolean): string {
  return path.join(
    /* turbopackIgnore: true */ process.cwd(),
    "node_modules",
    "@fontsource-variable",
    family,
    "files",
    `${family}-${script}-wght-${italic ? "italic" : "normal"}.woff2`,
  );
}

function load(family: FontFamily, script: string, style: FontStyle): Font {
  let font = create(readFileSync(fontFile(family, script, style.italic))) as Font;
  if (style.bold) font = font.getVariation({ wght: 700 });
  const layout = font.layout.bind(font);
  // pdfkit tells fonts apart by this name.
  const name = `${family}-${script}-${style.bold ? "Bold" : "Regular"}${style.italic ? "Italic" : ""}`;
  Object.defineProperties(font, {
    postscriptName: { value: name },
    createSubset: { value: () => new OutlineSubset(font) },
    // No joined letters (fi, ffi): some programs lose them when text is copied or searched.
    layout: { value: (text: string) => layout(text, { liga: false, clig: false, dlig: false }) },
  });
  return font;
}

export interface FontRun {
  font: Font;
  text: string;
}

/** Characters that never show and need no letter shape. */
const INVISIBLE = /^(?:\u00ad|[\u200b-\u200f]|\u2060|[\ufe00-\ufe0f]|\ufeff)$/;

export class FontSet {
  readonly family: FontFamily;
  /** Letters asked for that these fonts have no shape for. */
  readonly missing = new Set<string>();
  private readonly fonts = new Map<string, Font>();
  private readonly choices = new Map<string, Font | null>();

  constructor(family: FontFamily) {
    this.family = family;
  }

  private font(script: string, style: FontStyle): Font {
    const key = `${script}:${String(style.bold)}:${String(style.italic)}`;
    let font = this.fonts.get(key);
    if (!font) {
      font = load(this.family, script, style);
      this.fonts.set(key, font);
    }
    return font;
  }

  main(style: FontStyle): Font {
    return this.font("latin", style);
  }

  private choose(char: string, style: FontStyle): Font | null {
    const key = `${char}:${String(style.bold)}:${String(style.italic)}`;
    let choice = this.choices.get(key);
    if (choice === undefined) {
      const code = char.codePointAt(0) ?? 0;
      choice =
        SCRIPTS[this.family]
          .map((script) => this.font(script, style))
          .find((font) => font.hasGlyphForCodePoint(code)) ?? null;
      this.choices.set(key, choice);
    }
    return choice;
  }

  /** Splits text into stretches that one font file can draw. */
  split(text: string, style: FontStyle): FontRun[] {
    const runs: FontRun[] = [];
    for (const char of text) {
      if (INVISIBLE.test(char)) continue;
      const last = runs[runs.length - 1];
      let font = this.choose(char, style);
      if (!font) {
        this.missing.add(char);
        font = this.main(style);
      } else if (last && last.font.hasGlyphForCodePoint(char.codePointAt(0) ?? 0)) {
        font = last.font; // Spaces and marks stay with the word before them.
      }
      if (last?.font === font) last.text += char;
      else runs.push({ font, text: char });
    }
    return runs;
  }
}
