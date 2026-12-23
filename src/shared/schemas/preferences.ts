import { z } from "zod";

export const THEMES = ["system", "light", "dark"] as const;
export const themeSchema = z.enum(THEMES);
export type Theme = z.infer<typeof themeSchema>;

// Layout preferences (UI-005, LIB-004): how the library is viewed and how the project
// sidebar is arranged. Unknown or invalid stored values fall back to defaults instead of
// breaking the page, so old rows keep working when fields are added.

export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 450;
export const SIDEBAR_DEFAULT = 300;

export const LIBRARY_TABS = ["novels", "series", "images", "research", "prompts"] as const;
export const LIBRARY_GROUPS = ["none", "series", "status"] as const;
export const LIBRARY_VIEWS = ["grid", "list"] as const;
export const SIDEBAR_TABS = ["codex", "snippets", "chats"] as const;
export const PLAN_VIEWS = ["grid", "outline", "matrix"] as const;
export type PlanView = (typeof PLAN_VIEWS)[number];
export const PLAN_CARD_SIZES = ["compact", "normal", "large"] as const;
export const PLAN_ARRANGEMENTS = ["columns", "rows"] as const;
/** What the Matrix shows as columns (ADR-074). */
export const MATRIX_SOURCES = ["type", "category", "tag", "field", "pov", "labels"] as const;

export const libraryLayoutSchema = z.object({
  tab: z.enum(LIBRARY_TABS).catch("novels"),
  sort: z.enum(["manual", "title", "updated", "created"]).catch("manual"),
  group: z.enum(LIBRARY_GROUPS).catch("series"),
  view: z.enum(LIBRARY_VIEWS).catch("grid"),
});
export type LibraryLayout = z.infer<typeof libraryLayoutSchema>;

export const PLAN_DEFAULT = {
  view: "grid",
  summaries: true,
  cardSize: "normal",
  arrangement: "columns",
  mentions: true,
  matrixSource: "type",
  matrixValue: "character",
  matrixSwap: false,
} as const;

/**
 * Plan workspace (ADR-048, ADR-074): the view, whether summaries show, scene card
 * appearance (PLN-011) and the Matrix's columns and orientation.
 */
export const planLayoutSchema = z.object({
  view: z.enum(PLAN_VIEWS).catch(PLAN_DEFAULT.view),
  summaries: z.boolean().catch(PLAN_DEFAULT.summaries),
  cardSize: z.enum(PLAN_CARD_SIZES).catch(PLAN_DEFAULT.cardSize),
  arrangement: z.enum(PLAN_ARRANGEMENTS).catch(PLAN_DEFAULT.arrangement),
  mentions: z.boolean().catch(PLAN_DEFAULT.mentions),
  matrixSource: z.enum(MATRIX_SOURCES).catch(PLAN_DEFAULT.matrixSource),
  /** The type, category, tag name or field id the columns come from. */
  matrixValue: z.string().max(200).catch(PLAN_DEFAULT.matrixValue),
  matrixSwap: z.boolean().catch(PLAN_DEFAULT.matrixSwap),
});
export type PlanLayout = z.infer<typeof planLayoutSchema>;

/** Write workspace (ADR-055): how the manuscript is shown. */
export const WRITE_FONTS = [
  "literata",
  "source-serif",
  "system-serif",
  "sans",
  "dyslexic",
] as const;
export const WRITE_WIDTHS = ["narrow", "medium", "wide"] as const;
export const WRITE_SPACINGS = ["compact", "normal", "relaxed"] as const;
export const WRITE_SCOPES = ["scene", "chapter", "act", "novel"] as const;
export const WRITE_PARAGRAPHS = ["indented", "small", "large"] as const;
export const WRITE_ALIGNS = ["left", "justify"] as const;
export const WRITE_DIVIDERS = ["asterism", "stars", "line", "space"] as const;
export const PAGE_WORDS_MIN = 100;
export const PAGE_WORDS_MAX = 600;
export const READ_SPEED_MIN = 100;
export const READ_SPEED_MAX = 600;
export const WRITE_SIZE_MIN = 14;
export const WRITE_SIZE_MAX = 28;
export type WriteScope = (typeof WRITE_SCOPES)[number];

const WRITE_DEFAULT = {
  font: "literata",
  size: 18,
  width: "medium",
  spacing: "normal",
  scope: "chapter",
  panel: true,
  paragraphs: "small",
  align: "left",
  divider: "asterism",
  wordsPerPage: 250,
  wordsPerMinute: 230,
} as const;

export const writeLayoutSchema = z.object({
  font: z.enum(WRITE_FONTS).catch(WRITE_DEFAULT.font),
  size: z.int().min(WRITE_SIZE_MIN).max(WRITE_SIZE_MAX).catch(WRITE_DEFAULT.size),
  width: z.enum(WRITE_WIDTHS).catch(WRITE_DEFAULT.width),
  spacing: z.enum(WRITE_SPACINGS).catch(WRITE_DEFAULT.spacing),
  scope: z.enum(WRITE_SCOPES).catch(WRITE_DEFAULT.scope),
  panel: z.boolean().catch(WRITE_DEFAULT.panel),
  paragraphs: z.enum(WRITE_PARAGRAPHS).catch(WRITE_DEFAULT.paragraphs),
  align: z.enum(WRITE_ALIGNS).catch(WRITE_DEFAULT.align),
  divider: z.enum(WRITE_DIVIDERS).catch(WRITE_DEFAULT.divider),
  wordsPerPage: z.int().min(PAGE_WORDS_MIN).max(PAGE_WORDS_MAX).catch(WRITE_DEFAULT.wordsPerPage),
  wordsPerMinute: z
    .int()
    .min(READ_SPEED_MIN)
    .max(READ_SPEED_MAX)
    .catch(WRITE_DEFAULT.wordsPerMinute),
});
export type WriteLayout = z.infer<typeof writeLayoutSchema>;

/** The entry and snippet panel (ADR-066): floating, pinned beside the page, or a split. */
export const PANEL_MODES = ["floating", "pinned", "split", "full"] as const;
export type PanelMode = (typeof PANEL_MODES)[number];
export const PANEL_WIDTH_MIN = 320;
export const PANEL_WIDTH_MAX = 420;
export const PANEL_SPLIT_MIN = 30;
export const PANEL_SPLIT_MAX = 70;
const PANEL_DEFAULT = { mode: "pinned", width: 380, split: 50 } as const;
export const panelLayoutSchema = z.object({
  mode: z.enum(PANEL_MODES).catch(PANEL_DEFAULT.mode),
  width: z.int().min(PANEL_WIDTH_MIN).max(PANEL_WIDTH_MAX).catch(PANEL_DEFAULT.width),
  split: z.int().min(PANEL_SPLIT_MIN).max(PANEL_SPLIT_MAX).catch(PANEL_DEFAULT.split),
});
export type PanelLayout = z.infer<typeof panelLayoutSchema>;

export const layoutSchema = z.object({
  sidebarWidth: z.int().min(SIDEBAR_MIN).max(SIDEBAR_MAX).catch(SIDEBAR_DEFAULT),
  sidebarCollapsed: z.boolean().catch(false),
  sidebarTab: z.enum(SIDEBAR_TABS).catch("codex"),
  library: libraryLayoutSchema.catch({
    tab: "novels",
    sort: "manual",
    group: "series",
    view: "grid",
  }),
  plan: planLayoutSchema.catch({ ...PLAN_DEFAULT }),
  write: writeLayoutSchema.catch({ ...WRITE_DEFAULT }),
  panel: panelLayoutSchema.catch({ ...PANEL_DEFAULT }),
});
export type Layout = z.infer<typeof layoutSchema>;

/** Parses a stored layout, filling every missing or invalid field with its default. */
export function readLayout(value: unknown): Layout {
  const source = typeof value === "object" && value !== null ? value : {};
  const { library, plan, write, panel } = source as {
    library?: unknown;
    plan?: unknown;
    write?: unknown;
    panel?: unknown;
  };
  const object = (value: unknown) => (typeof value === "object" && value !== null ? value : {});
  return layoutSchema.parse({
    ...source,
    library: object(library),
    plan: object(plan),
    write: object(write),
    panel: object(panel),
  });
}

export const preferencesSchema = z.object({
  theme: themeSchema,
  layout: layoutSchema,
  version: z.int().min(1),
});
export type Preferences = z.infer<typeof preferencesSchema>;

/** Strict versions for writes: invalid values are rejected, not silently replaced. */
const libraryLayoutPatch = z.strictObject({
  tab: z.enum(LIBRARY_TABS).optional(),
  sort: z.enum(["manual", "title", "updated", "created"]).optional(),
  group: z.enum(LIBRARY_GROUPS).optional(),
  view: z.enum(LIBRARY_VIEWS).optional(),
});
export const layoutPatchSchema = z.strictObject({
  sidebarWidth: z.int().min(SIDEBAR_MIN).max(SIDEBAR_MAX).optional(),
  sidebarCollapsed: z.boolean().optional(),
  sidebarTab: z.enum(SIDEBAR_TABS).optional(),
  library: libraryLayoutPatch.optional(),
  plan: z
    .strictObject({
      view: z.enum(PLAN_VIEWS).optional(),
      summaries: z.boolean().optional(),
      cardSize: z.enum(PLAN_CARD_SIZES).optional(),
      arrangement: z.enum(PLAN_ARRANGEMENTS).optional(),
      mentions: z.boolean().optional(),
      matrixSource: z.enum(MATRIX_SOURCES).optional(),
      matrixValue: z.string().max(200).optional(),
      matrixSwap: z.boolean().optional(),
    })
    .optional(),
  write: z
    .strictObject({
      font: z.enum(WRITE_FONTS).optional(),
      size: z.int().min(WRITE_SIZE_MIN).max(WRITE_SIZE_MAX).optional(),
      width: z.enum(WRITE_WIDTHS).optional(),
      spacing: z.enum(WRITE_SPACINGS).optional(),
      scope: z.enum(WRITE_SCOPES).optional(),
      panel: z.boolean().optional(),
      paragraphs: z.enum(WRITE_PARAGRAPHS).optional(),
      align: z.enum(WRITE_ALIGNS).optional(),
      divider: z.enum(WRITE_DIVIDERS).optional(),
      wordsPerPage: z.int().min(PAGE_WORDS_MIN).max(PAGE_WORDS_MAX).optional(),
      wordsPerMinute: z.int().min(READ_SPEED_MIN).max(READ_SPEED_MAX).optional(),
    })
    .optional(),
  panel: z
    .strictObject({
      mode: z.enum(PANEL_MODES).optional(),
      width: z.int().min(PANEL_WIDTH_MIN).max(PANEL_WIDTH_MAX).optional(),
      split: z.int().min(PANEL_SPLIT_MIN).max(PANEL_SPLIT_MAX).optional(),
    })
    .optional(),
});
export type LayoutPatch = z.infer<typeof layoutPatchSchema>;

export const preferencesPatchSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    theme: themeSchema.optional(),
    layout: layoutPatchSchema.optional(),
  })
  .refine((patch) => patch.theme !== undefined || patch.layout !== undefined, {
    error: "Nothing to change.",
  });
export type PreferencesPatch = z.infer<typeof preferencesPatchSchema>;

/** Applies a layout patch on top of a full layout. */
export function mergeLayout(current: Layout, patch: LayoutPatch): Layout {
  return readLayout({
    ...current,
    ...Object.fromEntries(
      Object.entries(patch).filter(([key]) => !["library", "plan", "write", "panel"].includes(key)),
    ),
    library: { ...current.library, ...(patch.library ?? {}) },
    plan: { ...current.plan, ...(patch.plan ?? {}) },
    write: { ...current.write, ...(patch.write ?? {}) },
    panel: { ...current.panel, ...(patch.panel ?? {}) },
  });
}
