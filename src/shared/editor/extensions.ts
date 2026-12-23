import { mergeAttributes, Node, type Extensions } from "@tiptap/core";
import Highlight from "@tiptap/extension-highlight";
import StarterKit from "@tiptap/starter-kit";
import { LABEL_COLORS } from "@/shared/schemas/structure.ts";

// The manuscript schema (MAN-001/002/007/008, ADR-053), shared by the editor in the browser
// and by validation, word counting and export on the server. No React and no DOM access
// here: node views are added on the client by extending these nodes.

/** Links may only point at web pages or e-mail addresses (no javascript:, data:, file:). */
export function isAllowedLink(url: string): boolean {
  try {
    const parsed = new URL(url, "https://placeholder.invalid");
    return ["http:", "https:", "mailto:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

function booleanAttribute(name: string, fallback: boolean) {
  return {
    default: fallback,
    parseHTML: (element: HTMLElement) => {
      const value = element.getAttribute(`data-${name}`);
      return value === null ? fallback : value === "true";
    },
    renderHTML: (attributes: Record<string, unknown>) => ({
      [`data-${name}`]: String(attributes[name] === true),
    }),
  };
}

function textAttribute(name: string) {
  return {
    default: "",
    parseHTML: (element: HTMLElement) => element.getAttribute(`data-${name}`) ?? "",
    renderHTML: (attributes: Record<string, unknown>) => ({
      [`data-${name}`]: typeof attributes[name] === "string" ? attributes[name] : "",
    }),
  };
}

/**
 * A scene beat: a planning instruction inside the prose ("She finds the letter"). Not prose:
 * excluded from word counts and export by default; AI may see it (Phase 9 uses it).
 */
export const SceneBeat = Node.create({
  name: "sceneBeat",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      id: textAttribute("id"),
      instruction: textAttribute("instruction"),
      countWords: booleanAttribute("count-words", false),
      export: booleanAttribute("export", false),
      aiVisible: booleanAttribute("ai-visible", true),
    };
  },
  parseHTML() {
    return [{ tag: "div[data-scene-beat]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-scene-beat": "" })];
  },
});

export const SECTION_COLORS = LABEL_COLORS;

/**
 * A named section of a scene (an alternative take, notes, a flashback…) with its own rules
 * for counting, export and AI visibility. Sections hold ordinary blocks, not other sections.
 */
export const ManuscriptSection = Node.create({
  name: "manuscriptSection",
  group: "block",
  content:
    "(paragraph | heading | bulletList | orderedList | blockquote | horizontalRule | sceneBeat)+",
  defining: true,
  isolating: true,
  addAttributes() {
    return {
      id: textAttribute("id"),
      title: textAttribute("title"),
      color: {
        default: "slate",
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute("data-color");
          return (SECTION_COLORS as readonly string[]).includes(value ?? "") ? value : "slate";
        },
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-color": typeof attributes.color === "string" ? attributes.color : "slate",
        }),
      },
      countWords: booleanAttribute("count-words", true),
      export: booleanAttribute("export", true),
      aiVisible: booleanAttribute("ai-visible", true),
    };
  },
  parseHTML() {
    return [{ tag: "section[data-manuscript-section]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["section", mergeAttributes(HTMLAttributes, { "data-manuscript-section": "" }), 0];
  },
});

/** Whether a highlight colour is one of the palette names (ADR-075). */
export function isHighlightColor(value: unknown): value is (typeof LABEL_COLORS)[number] {
  return typeof value === "string" && (LABEL_COLORS as readonly string[]).includes(value);
}

/**
 * Highlights with an optional palette colour (ADR-075), stored as `color` and written to
 * HTML only as `data-color`. Inline styles are never read or written; a highlight without a
 * colour shows the default, so older documents stay valid (schema version 1).
 */
const PaletteHighlight = Highlight.extend({
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (element: HTMLElement) => {
          const value = element.getAttribute("data-color");
          return isHighlightColor(value) ? value : null;
        },
        renderHTML: (attributes: Record<string, unknown>) =>
          isHighlightColor(attributes.color) ? { "data-color": attributes.color } : {},
      },
    };
  },
}).configure({ multicolor: false });

function formattingExtensions(): Extensions {
  return [
    StarterKit.configure({
      code: false,
      codeBlock: false,
      heading: { levels: [2, 3, 4] },
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        defaultProtocol: "https",
        protocols: ["http", "https", "mailto"],
        isAllowedUri: (url) => isAllowedLink(url),
        HTMLAttributes: { rel: "noopener noreferrer nofollow", target: null },
      },
    }),
    PaletteHighlight,
  ];
}

/** The extension list that defines the document schema. Keep in step with SCHEMA_VERSION. */
export function manuscriptExtensions(): Extensions {
  return [...formattingExtensions(), SceneBeat, ManuscriptSection];
}

/**
 * Notes: Codex descriptions and research, progression text and snippets (ADR-057). The
 * manuscript's formatting without beats and sections.
 */
export function noteExtensions(): Extensions {
  return formattingExtensions();
}
