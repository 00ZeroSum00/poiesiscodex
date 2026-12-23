import { z } from "zod";

// Working tabs (UI-016, ADR-151): what an author keeps open in one novel. This browser
// remembers ids, order and places only, never titles or text; titles come from the server.

export const TAB_KINDS = ["scene", "entry", "musing", "chat"] as const;
export type TabKind = (typeof TAB_KINDS)[number];
export const TAB_KIND_LABEL: Record<TabKind, string> = {
  scene: "Scene",
  entry: "Codex entry",
  musing: "Musing",
  chat: "Chat",
};

/** More than anyone reads at once, and few enough to look up in one request. */
export const TABS_MAX = 20;

export interface TabItem {
  kind: TabKind;
  id: string;
}

const placeSchema = z.object({
  /** How far it was scrolled: px, or a part of `block` when that is given. */
  top: z.number().optional(),
  /** Where the cursor was in the text. */
  pos: z.number().int().nonnegative().optional(),
  /** In a text: the paragraph at the top of the view; `top` is then the part of it above. */
  block: z.number().int().min(0).optional(),
  /** The section of a Codex entry that was shown. */
  section: z.string().max(40).optional(),
});
export type TabPlace = z.infer<typeof placeSchema>;

const itemSchema = z.object({ kind: z.enum(TAB_KINDS), id: z.uuid() });
const tabSchema = itemSchema.extend({ place: placeSchema.optional() });
export type WorkingTab = TabItem & { place?: TabPlace | undefined };

export const tabKey = (tab: TabItem) => `${tab.kind}:${tab.id}`;
export const sameTab = (a: TabItem | null, b: TabItem | null) =>
  a !== null && b !== null && a.kind === b.kind && a.id === b.id;

/** What was stored, without anything that isn't a tab. Never throws. */
export function readTabs(stored: string | null): WorkingTab[] {
  if (!stored) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(stored);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const tabs: WorkingTab[] = [];
  for (const item of raw) {
    const parsed = tabSchema.safeParse(item);
    if (parsed.success && !tabs.some((tab) => sameTab(tab, parsed.data))) tabs.push(parsed.data);
  }
  return tabs.slice(0, TABS_MAX);
}

/** Adds a tab after `after` (else at the end). The same list when it is there or full. */
export function addTab(
  tabs: WorkingTab[],
  item: TabItem,
  after: TabItem | null = null,
): WorkingTab[] {
  if (tabs.length >= TABS_MAX || tabs.some((tab) => sameTab(tab, item))) return tabs;
  const index = tabs.findIndex((tab) => sameTab(tab, after));
  const next = [...tabs];
  next.splice(index === -1 ? tabs.length : index + 1, 0, { kind: item.kind, id: item.id });
  return next;
}

export const removeTab = (tabs: WorkingTab[], item: TabItem) =>
  tabs.filter((tab) => !sameTab(tab, item));

/** The tab to show when `item` closes: the one after it, else the one before. */
export function neighbour(tabs: WorkingTab[], item: TabItem): WorkingTab | null {
  const index = tabs.findIndex((tab) => sameTab(tab, item));
  return index === -1 ? null : (tabs[index + 1] ?? tabs[index - 1] ?? null);
}

/** Puts a tab at `index`, counted in the list without it. */
export function moveTab(tabs: WorkingTab[], item: TabItem, index: number): WorkingTab[] {
  const tab = tabs.find((entry) => sameTab(entry, item));
  if (!tab) return tabs;
  const rest = removeTab(tabs, item);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, tab);
  return rest.every((entry, i) => entry === tabs[i]) ? tabs : rest;
}

export function placeTab(tabs: WorkingTab[], item: TabItem, place: TabPlace): WorkingTab[] {
  return tabs.map((tab) => (sameTab(tab, item) ? { ...tab, place } : tab));
}

// ---- Looking tabs up on the server -----------------------------------------------------------

/** `items`: "scene:<id>,entry:<id>,…" */
export const tabsQuerySchema = z.strictObject({
  items: z
    .string()
    .max(2000)
    .default("")
    .transform((value) =>
      value
        .split(",")
        .filter(Boolean)
        .map((part) => {
          const [kind, id] = part.split(":");
          return { kind, id };
        }),
    )
    .pipe(z.array(itemSchema).max(TABS_MAX)),
});

export interface TabInfoDto extends TabItem {
  title: string;
  /** For a scene, its chapter's title. */
  detail: string;
  archived: boolean;
  /** Why it can't stay open: archived scene, in the trash, or not in this novel any more. */
  closed: "archived" | "trash" | "gone" | null;
}

const UNNAMED: Record<TabKind, string> = {
  scene: "A scene",
  entry: "A Codex entry",
  musing: "A musing",
  chat: "A chat",
};

/** What the author is told when a tab closes by itself. */
export function closedMessage(kind: TabKind, title: string, why: TabInfoDto["closed"]): string {
  const what = title ? `“${title}”` : UNNAMED[kind];
  if (why === "archived") return `${what} was archived, so its tab is closed`;
  if (why === "trash") return `${what} is in the trash, so its tab is closed`;
  return `${what} isn’t in this novel any more, so its tab is closed`;
}
