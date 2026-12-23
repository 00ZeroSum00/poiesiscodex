import { detectMentions, type MatchRule } from "@/shared/codex/mentions.ts";
import type { PromptTypeName } from "@/shared/prompts/catalogue.ts";
import {
  formatBlock,
  insertedNames,
  renderTemplate,
  TemplateError,
  type DataBlock,
  type TemplateValue,
} from "@/shared/prompts/template.ts";
import type {
  ContextBudgetDto,
  ContextIssue,
  ContextMode,
  ManifestItem,
  ManifestReason,
} from "@/shared/schemas/context.ts";

// The pure half of the context engine (ADR-090, ADR-091). `assemble` turns a snapshot that
// `gather` loaded (already limited to what the actor may see, at the target story position)
// into the exact messages, a manifest and issues. No I/O, no clock, no randomness: the same
// snapshot always gives byte-identical output, which is what makes the preview hash work.

/** Characters per token used for estimates: deliberately high (ADR-091). */
export const CHARS_PER_TOKEN = 3;
/** The prose window never takes more than this many characters (ADR-091 as built). */
export const PROSE_WINDOW_CHARS = 6000;
/** Rewrite: text after the selection, at most. */
export const PROSE_AFTER_CHARS = 1500;

export const estimateTokens = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);
export const overheadFor = (messages: number) => 64 + 4 * messages;
/** Each prior chat turn is a message of its own: its overhead, in characters. */
const TURN_OVERHEAD_CHARS = 4 * CHARS_PER_TOKEN;

export interface ProseScene {
  sceneId: string;
  label: string;
  version: number;
  paragraphs: string[];
}

/** A prior chat turn (ADR-096): the author's words or the chosen answer's text. */
export interface HistoryTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Chosen by the author: always sent, never dropped. */
  required: boolean;
}

export interface CandidateEntry {
  id: string;
  name: string;
  version: number;
  visibility: "always" | "detected" | "manual" | "never";
  /** The entry as it stands at the target position, hidden fields left out. */
  text: string;
  related: { id: string; kind: string }[];
}

export interface CandidateSnippet {
  id: string;
  title: string;
  version: number;
  visibility: "always" | "manual" | "never";
  text: string;
}

/** A research passage the author chose (ADR-125). */
export interface CandidateResearch {
  id: string;
  documentId: string;
  title: string;
  /** "p. 12" or the section. */
  place: string;
  /** The document's version, for the manifest. */
  version: number;
  text: string;
}

export interface OutlineItem {
  sceneId: string;
  label: string;
  version: number;
  summary: string;
}

export interface SnapshotPrompt {
  id: string;
  ref: string;
  name: string;
  source: "explicit" | "novel" | "series" | "account" | "built-in";
  type: PromptTypeName | null;
  systemTemplate: string;
  userTemplate: string;
  /** Inputs with the author's values (defaults applied); strings, as rendered. */
  inputValues: Record<string, string>;
  missingInputs: string[];
  components: Record<string, string>;
  issues: string[];
  /** The chosen persona (ADR-121); its text is in `components` under the default voice. */
  persona: {
    id: string;
    ref: string;
    name: string;
    placement: "replaced" | "added";
    chars: number;
  } | null;
}

export interface ContextSnapshot {
  task: PromptTypeName;
  mode: ContextMode;
  novel: { id: string; title: string; pov: string; tense: string };
  scene: {
    id: string;
    label: string;
    title: string;
    version: number;
    summary: string;
    pov: string;
    povEntryId: string | null;
    /** The whole scene's prose (summary task). */
    paragraphs: string[];
  } | null;
  request: string;
  beat: string;
  selection: string;
  /** Rewrite: whether the selection was found in the scene. */
  selectionFound: boolean;
  /** Beat: whether the beat block was found in the saved scene (true when not looked up). */
  beatFound: boolean;
  /** Chat: scenes the author chose (required). */
  chosenScenes: ProseScene[];
  /** Chat: earlier turns of the thread, oldest first. */
  history: HistoryTurn[];
  /** Prose of the target scene before the insertion point / selection. */
  before: string[];
  /** Rewrite: prose of the target scene after the selection. */
  after: string[];
  /** Earlier scenes of the novel, story order (nearest last), as loaded for the window. */
  earlier: ProseScene[];
  outline: OutlineItem[];
  entries: CandidateEntry[];
  references: string[];
  rules: MatchRule[];
  snippets: CandidateSnippet[];
  /** Chosen research passages (required; empty unless the author chose some). */
  research: CandidateResearch[];
  explicit: { codex: string[]; snippets: string[] };
  prompt: SnapshotPrompt;
  budget: { contextToUse: number; source: ContextBudgetDto["source"]; reservedOutput: number };
}

export interface Assembled {
  messages: { role: "system" | "user" | "assistant"; content: string }[];
  manifest: ManifestItem[];
  issues: ContextIssue[];
  budget: ContextBudgetDto;
}

// ----- helpers ----------------------------------------------------------------------------

const block = (kind: string, label: string, text: string): DataBlock => ({ kind, label, text });
const blockChars = (b: DataBlock) => formatBlock(b).length + 2;
const byName = <T extends { name: string; id: string }>(a: T, b: T) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Everything that decides what is sent, separate from how it renders. */
interface Selection {
  beforeParagraphs: number; // from the end of `before`
  earlierParagraphs: Map<string, number>; // per scene: kept from its end
  afterParagraphs: number; // from the start of `after`
  summary: boolean;
  entries: string[]; // included entry ids, in render order
  outlineLines: number; // from the target backwards
  snippets: string[];
  history: string[]; // optional turn ids included
}

// ----- assemble ---------------------------------------------------------------------------

export function assemble(s: ContextSnapshot): Assembled {
  const issues: ContextIssue[] = [];
  const manifest: ManifestItem[] = [];
  const p = s.prompt;
  const component = (slug: string) => p.components[slug] ?? null;
  const inserted = new Set([
    ...insertedNames(p.systemTemplate, component),
    ...insertedNames(p.userTemplate, component),
  ]);
  const uses = (name: string) => inserted.has(name);

  // --- Prompt problems (blocking) ---
  for (const message of p.issues) issues.push({ blocking: true, code: "prompt_invalid", message });
  if (p.type !== s.task) {
    issues.push({
      blocking: true,
      code: "prompt_wrong_type",
      message: `“${p.name}” is not a ${s.task} prompt.`,
    });
  }
  for (const key of p.missingInputs) {
    issues.push({ blocking: true, code: "input_missing", message: `Fill in “${key}”.` });
  }
  if (s.task === "rewrite" && !s.selectionFound) {
    issues.push({
      blocking: true,
      code: "selection_not_found",
      message: "The text to rewrite was not found in this scene. Copy it from the scene exactly.",
    });
  }
  if (s.task === "beat" && !s.beatFound) {
    issues.push({
      blocking: true,
      code: "beat_not_found",
      message: "This beat is not in the saved scene. Let the scene save, then try again.",
    });
  }
  if (s.mode === "novel_end") {
    issues.push({
      blocking: false,
      code: "spoilers",
      message:
        "Whole-novel context: the Codex is as it stands at the end of this novel, and later scenes are included.",
    });
  }
  if (s.budget.source === "assumed") {
    issues.push({
      blocking: false,
      code: "context_assumed",
      message: `This model's context size is unknown, so ${String(s.budget.contextToUse)} tokens are assumed. Set it in AI settings if you know it.`,
    });
  }

  // --- Entries: why each candidate is a candidate ---
  const entryById = new Map(s.entries.map((e) => [e.id, e]));
  const reasons = new Map<string, ManifestReason>();
  const excluded = new Map<string, string>();
  const consider = (id: string, reason: ManifestReason) => {
    const entry = entryById.get(id);
    if (!entry || reasons.has(id) || excluded.has(id)) return;
    if (reason === "explicit") {
      reasons.set(id, reason); // gather refuses `never` selections before we get here
      return;
    }
    if (entry.visibility === "never") excluded.set(id, "Hidden from AI.");
    else if (entry.visibility === "manual") excluded.set(id, "Sent only when you choose it.");
    else reasons.set(id, reason);
  };
  for (const id of s.explicit.codex) consider(id, "explicit");
  if (s.scene?.povEntryId) consider(s.scene.povEntryId, "pov");
  for (const id of [...s.references].sort()) consider(id, "reference");

  // --- Snippets ---
  const snippetById = new Map(s.snippets.map((x) => [x.id, x]));

  // --- Values: required parts ---
  const strings = new Map<string, TemplateValue>([
    ["novel.title", s.novel.title],
    ["novel.pov", s.novel.pov],
    ["novel.tense", s.novel.tense],
    ["scene.title", s.scene?.title ?? ""],
    ["scene.pov", s.scene?.pov ?? ""],
    ["request", s.request.trim()],
    ["beat", s.beat.trim()],
    ...Object.entries(p.inputValues).map(([k, v]) => [`input.${k}`, v] as [string, string]),
  ]);
  const required = new Map<string, TemplateValue>(strings);
  if (s.selection.trim()) required.set("selection", [block("selection", "", s.selection)]);
  if (s.task === "summary" && s.scene) {
    required.set("scene.text", [block("scene", s.scene.label, s.scene.paragraphs.join("\n\n"))]);
  }
  if (s.chosenScenes.length > 0) {
    required.set(
      "scenes",
      s.chosenScenes.map((scene) => block("prose", scene.label, scene.paragraphs.join("\n\n"))),
    );
    if (!uses("scenes")) {
      issues.push({
        blocking: true,
        code: "prompt_missing_variable",
        message: `“${p.name}” has no {{scenes}}, so the scenes you chose can't be sent. Choose another prompt or clear them.`,
      });
    }
  }
  const researchBlock = (x: CandidateResearch) =>
    block("research", `${x.title}, ${x.place}`, x.text);
  if (s.research.length > 0) {
    required.set("research", s.research.map(researchBlock));
    if (!uses("research")) {
      issues.push({
        blocking: true,
        code: "prompt_missing_variable",
        message: `“${p.name}” has no {{research}}, so the research you chose can't be sent. Choose another prompt or clear it.`,
      });
    }
  }
  const requiredTurns = s.history.filter((t) => t.required).map((t) => t.id);
  const explicitEntries = s.explicit.codex.filter((id) => entryById.has(id));
  const explicitSnippets = s.explicit.snippets.filter((id) => snippetById.has(id));
  if (explicitEntries.length > 0 && !uses("codex")) {
    issues.push({
      blocking: true,
      code: "prompt_missing_variable",
      message: `“${p.name}” has no {{codex}}, so the entries you chose can't be sent. Choose another prompt or clear them.`,
    });
  }
  if (explicitSnippets.length > 0 && !uses("musings")) {
    issues.push({
      blocking: true,
      code: "prompt_missing_variable",
      message: `“${p.name}” has no {{musings}}, so the musings you chose can't be sent. Choose another prompt or clear them.`,
    });
  }

  const sceneLabel = s.scene?.label ?? "This scene";
  const entryBlock = (id: string, includeRelated: boolean): DataBlock => {
    const entry = entryById.get(id);
    if (!entry) return block("codex entry", "", "");
    const related = includeRelated
      ? entry.related
          .map((r) => ({ r, other: entryById.get(r.id) }))
          .filter(({ other }) => other && other.visibility !== "never")
          .map(({ r, other }) => `${other?.name ?? ""}${r.kind ? ` (${r.kind})` : ""}`)
          .sort()
      : [];
    const text = related.length > 0 ? `${entry.text}\nRelated: ${related.join("; ")}` : entry.text;
    return block("codex entry", entry.name, text);
  };
  const outlineBlock = (lines: number): DataBlock[] => {
    if (lines <= 0) return [];
    const items = s.outline.slice(Math.max(0, s.outline.length - lines));
    return [block("outline", "", items.map((o) => `- ${o.label}: ${o.summary}`).join("\n"))];
  };

  const valuesFor = (sel: Selection | null): Map<string, TemplateValue> => {
    const values = new Map(required);
    const entries = sel ? sel.entries : explicitEntries;
    const snippets = sel ? sel.snippets : explicitSnippets;
    if (entries.length > 0)
      values.set(
        "codex",
        entries.map((id) => entryBlock(id, true)),
      );
    if (snippets.length > 0) {
      values.set(
        "musings",
        snippets.map((id) => {
          const x = snippetById.get(id);
          return block("musing", x?.title ?? "", x?.text ?? "");
        }),
      );
    }
    if (!sel) return values;
    const prose: DataBlock[] = [];
    for (const scene of s.earlier) {
      const keep = sel.earlierParagraphs.get(scene.sceneId) ?? 0;
      if (keep > 0)
        prose.push(block("prose", scene.label, scene.paragraphs.slice(-keep).join("\n\n")));
    }
    if (sel.beforeParagraphs > 0) {
      prose.push(block("prose", sceneLabel, s.before.slice(-sel.beforeParagraphs).join("\n\n")));
    }
    if (prose.length > 0) values.set("prose.before", prose);
    if (sel.afterParagraphs > 0) {
      values.set("prose.after", [
        block("prose", sceneLabel, s.after.slice(0, sel.afterParagraphs).join("\n\n")),
      ]);
    }
    if (sel.summary && s.scene)
      values.set("scene.summary", [block("summary", s.scene.label, s.scene.summary)]);
    const outline = outlineBlock(sel.outlineLines);
    if (outline.length > 0) values.set("outline", outline);
    return values;
  };

  const render = (values: Map<string, TemplateValue>, turnIds: readonly string[]) => {
    const env = { values, component };
    const system = renderTemplate(p.systemTemplate, env);
    const user = renderTemplate(p.userTemplate, env);
    const messages: Assembled["messages"] = [];
    if (system) messages.push({ role: "system", content: system });
    const keep = new Set(turnIds);
    for (const turn of s.history)
      if (keep.has(turn.id)) messages.push({ role: turn.role, content: turn.text });
    messages.push({ role: "user", content: user });
    const chars = messages.reduce((n, m) => n + m.content.length, 0);
    return {
      messages,
      chars: chars + keep.size * TURN_OVERHEAD_CHARS,
      estimate: estimateTokens(chars) + overheadFor(messages.length),
    };
  };
  const safeRender = (values: Map<string, TemplateValue>, turnIds: readonly string[] = []) => {
    try {
      return render(values, turnIds);
    } catch (error) {
      if (!(error instanceof TemplateError)) throw error;
      issues.push({ blocking: true, code: "prompt_invalid", message: error.message });
      return {
        messages: [{ role: "user" as const, content: "" }],
        chars: 0,
        estimate: overheadFor(1),
      };
    }
  };

  // --- Budget ---
  const overhead = overheadFor(2);
  const inputBudget = Math.max(0, s.budget.contextToUse - s.budget.reservedOutput - overhead);
  const limitChars = inputBudget * CHARS_PER_TOKEN;
  const instructionsOnly = safeRender(strings);
  const requiredRender = safeRender(valuesFor(null), requiredTurns);
  const fits = (r: { chars: number }) => estimateTokens(r.chars) <= inputBudget;
  const requiredFits = fits(requiredRender);
  if (!requiredFits) {
    issues.push({
      blocking: true,
      code: "required_too_large",
      message: `What you chose needs about ${String(estimateTokens(requiredRender.chars))} tokens, but only ${String(inputBudget)} are available (${String(s.budget.contextToUse)} context − ${String(s.budget.reservedOutput)} for the answer − ${String(overhead)} overhead). Shorten the text or choose fewer items; nothing has been sent.`,
    });
  }
  let room = requiredFits ? limitChars - requiredRender.chars : 0;

  // --- Optional parts, in keeping order (ADR-091) ---
  const sel: Selection = {
    beforeParagraphs: 0,
    earlierParagraphs: new Map(),
    afterParagraphs: 0,
    summary: false,
    entries: [...explicitEntries],
    outlineLines: 0,
    snippets: [...explicitSnippets],
    history: [],
  };
  const take = (chars: number) => {
    if (chars > room) return false;
    room -= chars;
    return true;
  };

  // 1. Prose window: nearest first, whole paragraphs, from the far end.
  const proseNotes = new Map<string, "included" | "truncated" | "dropped">();
  if (uses("prose.before")) {
    let window = Math.min(PROSE_WINDOW_CHARS, Math.floor(room / 2));
    const takeParagraphs = (paragraphs: string[]) => {
      let kept = 0;
      for (let i = paragraphs.length - 1; i >= 0; i--) {
        const cost = (paragraphs[i]?.length ?? 0) + 2;
        if (cost > window) break;
        window -= cost;
        room -= cost;
        kept++;
      }
      return kept;
    };
    sel.beforeParagraphs = takeParagraphs(s.before);
    let stopped = sel.beforeParagraphs < s.before.length;
    for (let i = s.earlier.length - 1; i >= 0; i--) {
      const scene = s.earlier[i];
      if (!scene) continue;
      const kept = stopped ? 0 : takeParagraphs(scene.paragraphs);
      if (kept > 0) room -= blockChars(block("prose", scene.label, "")); // markers
      sel.earlierParagraphs.set(scene.sceneId, kept);
      proseNotes.set(
        scene.sceneId,
        kept === 0 ? "dropped" : kept < scene.paragraphs.length ? "truncated" : "included",
      );
      if (kept < scene.paragraphs.length) stopped = true;
    }
  }
  if (uses("prose.after") && s.after.length > 0) {
    let window = Math.min(PROSE_AFTER_CHARS, Math.floor(room / 4));
    for (const paragraph of s.after) {
      const cost = paragraph.length + 2;
      if (cost > window) break;
      window -= cost;
      room -= cost;
      sel.afterParagraphs++;
    }
  }

  // 2. Scene summary, POV and referenced entries.
  const summaryUsed = uses("scene.summary") && Boolean(s.scene?.summary.trim());
  if (summaryUsed && s.scene)
    sel.summary = take(blockChars(block("summary", s.scene.label, s.scene.summary)));

  // Detection runs on the text that is actually being sent (ADR-090).
  const scanned = [
    s.request,
    s.beat,
    s.selection,
    ...s.chosenScenes.map((scene) => scene.paragraphs.join("\n")),
    ...s.history.filter((t) => t.required).map((t) => t.text),
    sel.summary ? (s.scene?.summary ?? "") : "",
    s.task === "summary" ? (s.scene?.paragraphs.join("\n") ?? "") : "",
    s.before.slice(s.before.length - sel.beforeParagraphs).join("\n"),
    s.after.slice(0, sel.afterParagraphs).join("\n"),
    ...s.earlier.map((scene) =>
      scene.paragraphs
        .slice(scene.paragraphs.length - (sel.earlierParagraphs.get(scene.sceneId) ?? 0))
        .join("\n"),
    ),
  ].join("\n\n");
  const ambiguous = new Map<string, string[]>();
  for (const found of detectMentions(scanned, s.rules)) {
    if (found.entryIds.length === 1) {
      const id = found.entryIds[0];
      if (id) consider(id, "detected");
    } else {
      ambiguous.set(found.text, [...found.entryIds].sort());
    }
  }
  for (const [text, ids] of [...ambiguous].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const names = ids.map((id) => entryById.get(id)?.name ?? "").filter(Boolean);
    if (ids.every((id) => reasons.has(id))) continue;
    issues.push({
      blocking: false,
      code: "ambiguous_alias",
      message: `“${text}” could mean ${names.join(" or ")}; neither was added for it. Choose the one you mean.`,
    });
  }
  for (const entry of s.entries) if (entry.visibility === "always") consider(entry.id, "always");

  const group = (reason: ManifestReason) =>
    s.entries.filter((e) => reasons.get(e.id) === reason).sort(byName);
  const dropped = new Set<string>();
  if (uses("codex")) {
    for (const reason of ["pov", "reference", "detected", "always"] as const) {
      for (const entry of group(reason)) {
        if (take(blockChars(entryBlock(entry.id, true)))) sel.entries.push(entry.id);
        else dropped.add(entry.id);
      }
    }
  }

  // 5. Outline: nearest scenes first.
  if (uses("outline")) {
    const header = blockChars(block("outline", "", ""));
    if (s.outline.length > 0 && take(header)) {
      for (let i = s.outline.length - 1; i >= 0; i--) {
        const o = s.outline[i];
        if (!o || !take(o.label.length + o.summary.length + 5)) break;
        sel.outlineLines++;
      }
    }
  }

  // 6. `always` snippets.
  if (uses("musings")) {
    for (const x of [...s.snippets]
      .filter((x) => x.visibility === "always" && !sel.snippets.includes(x.id))
      .sort((a, b) => byName({ name: a.title, id: a.id }, { name: b.title, id: b.id }))) {
      if (take(blockChars(block("musing", x.title, x.text)))) sel.snippets.push(x.id);
      else dropped.add(x.id);
    }
  }

  // 7. Earlier chat turns: newest first, until one does not fit (ADR-096).
  for (let i = s.history.length - 1; i >= 0; i--) {
    const turn = s.history[i];
    if (!turn || turn.required) continue;
    if (!take(turn.text.length + TURN_OVERHEAD_CHARS)) break;
    sel.history.unshift(turn.id);
  }
  const turnsOf = (selection: Selection) => {
    const keep = new Set([...requiredTurns, ...selection.history]);
    return s.history.filter((t) => keep.has(t.id)).map((t) => t.id);
  };

  // Final render; headings that appear with optional data can push it over: drop the
  // lowest-priority optional parts, one at a time, until it fits.
  let final = safeRender(valuesFor(sel), turnsOf(sel));
  while (requiredFits && !fits(final)) {
    if (sel.history.length > 0) sel.history.shift();
    else if (sel.snippets.length > explicitSnippets.length) dropped.add(sel.snippets.pop() ?? "");
    else if (sel.outlineLines > 0) sel.outlineLines--;
    else if (sel.entries.length > explicitEntries.length) dropped.add(sel.entries.pop() ?? "");
    else if (sel.summary) sel.summary = false;
    else if (sel.afterParagraphs > 0) sel.afterParagraphs--;
    else if ([...sel.earlierParagraphs.values()].some((n) => n > 0)) {
      const first = s.earlier.find((scene) => (sel.earlierParagraphs.get(scene.sceneId) ?? 0) > 0);
      if (first) {
        const n = (sel.earlierParagraphs.get(first.sceneId) ?? 1) - 1;
        sel.earlierParagraphs.set(first.sceneId, n);
        proseNotes.set(first.sceneId, n === 0 ? "dropped" : "truncated");
      }
    } else if (sel.beforeParagraphs > 0) sel.beforeParagraphs--;
    else break;
    final = safeRender(valuesFor(sel), turnsOf(sel));
  }

  // --- Manifest ---
  const est = (chars: number) => estimateTokens(chars);
  manifest.push({
    id: p.ref,
    type: "instructions",
    label: p.name,
    version: p.ref.split("@")[1] ?? null,
    reason: "prompt",
    status: "included",
    note: null,
    estimate: instructionsOnly.estimate,
  });
  if (p.persona) {
    manifest.push({
      id: p.persona.ref,
      type: "persona",
      label: `Persona: ${p.persona.name}`,
      version: p.persona.ref.split("@")[1] ?? null,
      reason: "explicit",
      status: "included",
      note:
        p.persona.placement === "replaced"
          ? "In place of the prompt's default voice (Writing partner)."
          : "Added at the start: this prompt has no default voice to replace.",
      estimate: est(p.persona.chars),
    });
  }
  const taskPart = (
    id: string,
    type: ManifestItem["type"],
    label: string,
    value: string,
    used: boolean,
  ) => {
    if (!value.trim()) return;
    manifest.push({
      id,
      type,
      label,
      version: null,
      reason: "task",
      status: used ? "included" : "excluded",
      note: used ? null : "This prompt doesn't use it.",
      estimate: est(value.length),
    });
  };
  taskPart("request", "request", "Your request", s.request, uses("request"));
  taskPart("beat", "beat", "Beat", s.beat, uses("beat"));
  taskPart("selection", "selection", "Selected text", s.selection, uses("selection"));
  if (s.task === "summary" && s.scene) {
    manifest.push({
      id: s.scene.id,
      type: "scene_text",
      label: s.scene.label,
      version: s.scene.version,
      reason: "task",
      status: uses("scene.text") ? "included" : "excluded",
      note: uses("scene.text") ? null : "This prompt doesn't use it.",
      estimate: est(s.scene.paragraphs.join("\n\n").length),
    });
  }
  if (uses("prose.before") || uses("prose.after")) {
    const usedBefore = uses("prose.before") ? s.before.length : 0;
    const usedAfter = uses("prose.after") ? s.after.length : 0;
    if (s.scene && usedBefore + usedAfter > 0) {
      const total = usedBefore + usedAfter;
      const kept = sel.beforeParagraphs + sel.afterParagraphs;
      const chars = [
        ...s.before.slice(s.before.length - sel.beforeParagraphs),
        ...s.after.slice(0, sel.afterParagraphs),
      ].join("\n\n").length;
      manifest.push({
        id: s.scene.id,
        type: "prose",
        label: `${s.scene.label} (this scene)`,
        version: s.scene.version,
        reason: "window",
        status: kept === 0 ? "dropped" : kept < total ? "truncated" : "included",
        note: kept < total ? `${String(kept)} of ${String(total)} paragraphs, nearest kept.` : null,
        estimate: est(chars),
      });
    }
    for (const scene of [...s.earlier].reverse()) {
      const kept = sel.earlierParagraphs.get(scene.sceneId) ?? 0;
      const status = proseNotes.get(scene.sceneId) ?? "dropped";
      manifest.push({
        id: scene.sceneId,
        type: "prose",
        label: scene.label,
        version: scene.version,
        reason: "window",
        status,
        note:
          status === "dropped"
            ? "Outside the prose window."
            : status === "truncated"
              ? `${String(kept)} of ${String(scene.paragraphs.length)} paragraphs, nearest kept.`
              : null,
        estimate: est(scene.paragraphs.slice(scene.paragraphs.length - kept).join("\n\n").length),
      });
    }
    if (
      sel.beforeParagraphs < s.before.length ||
      [...proseNotes.values()].some((v) => v !== "included")
    ) {
      issues.push({
        blocking: false,
        code: "truncated_prose",
        message: "Only the nearest prose fits; earlier text was left out.",
      });
    }
  }
  for (const scene of s.chosenScenes) {
    manifest.push({
      id: scene.sceneId,
      type: "prose",
      label: scene.label,
      version: scene.version,
      reason: "explicit",
      status: uses("scenes") ? "included" : "excluded",
      note: uses("scenes") ? null : "This prompt doesn't use chosen scenes.",
      estimate: est(scene.paragraphs.join("\n\n").length),
    });
  }
  if (s.scene?.summary.trim() && uses("scene.summary")) {
    manifest.push({
      id: s.scene.id,
      type: "scene_summary",
      label: `${s.scene.label} summary`,
      version: s.scene.version,
      reason: "task",
      status: sel.summary ? "included" : "dropped",
      note: sel.summary ? null : "No room left.",
      estimate: est(s.scene.summary.length),
    });
  }
  const entryOrder: string[] = [
    ...sel.entries,
    ...[...dropped].filter((id) => entryById.has(id)),
    ...[...excluded.keys()].sort(),
  ];
  const listedEntries = new Set<string>();
  for (const id of entryOrder) {
    const entry = entryById.get(id);
    if (!entry || listedEntries.has(id)) continue;
    listedEntries.add(id);
    const reason = reasons.get(id) ?? "detected";
    const isIncluded = sel.entries.includes(id);
    const isExcluded = excluded.has(id);
    manifest.push({
      id,
      type: "codex",
      label: entry.name,
      version: entry.version,
      reason,
      status: isExcluded
        ? "excluded"
        : !uses("codex")
          ? "excluded"
          : isIncluded
            ? "included"
            : "dropped",
      note: isExcluded
        ? (excluded.get(id) ?? null)
        : !uses("codex")
          ? "This prompt doesn't use the Codex."
          : isIncluded
            ? null
            : "No room left.",
      estimate: est(blockChars(entryBlock(id, true))),
    });
  }
  if (!uses("codex")) {
    for (const [id, reason] of reasons) {
      if (listedEntries.has(id)) continue;
      const entry = entryById.get(id);
      if (!entry) continue;
      manifest.push({
        id,
        type: "codex",
        label: entry.name,
        version: entry.version,
        reason,
        status: "excluded",
        note: "This prompt doesn't use the Codex.",
        estimate: est(blockChars(entryBlock(id, true))),
      });
    }
  }
  if (s.outline.length > 0 && uses("outline")) {
    const total = s.outline.length;
    manifest.push({
      id: "outline",
      type: "outline",
      label: "Outline",
      version: null,
      reason: "outline",
      status:
        sel.outlineLines === 0 ? "dropped" : sel.outlineLines < total ? "truncated" : "included",
      note:
        sel.outlineLines < total
          ? `${String(sel.outlineLines)} of ${String(total)} scenes, nearest kept.`
          : null,
      estimate: est(outlineBlock(sel.outlineLines).reduce((n, b) => n + blockChars(b), 0)),
    });
  }
  const snippetOrder = [...sel.snippets, ...[...dropped].filter((id) => snippetById.has(id))];
  for (const id of snippetOrder) {
    const x = snippetById.get(id);
    if (!x) continue;
    const isIncluded = sel.snippets.includes(id);
    manifest.push({
      id,
      type: "snippet",
      label: x.title,
      version: x.version,
      reason: s.explicit.snippets.includes(id) ? "explicit" : "always",
      status: isIncluded ? "included" : "dropped",
      note: isIncluded ? null : "No room left.",
      estimate: est(blockChars(block("musing", x.title, x.text))),
    });
  }
  for (const x of s.research) {
    manifest.push({
      id: x.id,
      type: "research",
      label: `Research: ${x.title}, ${x.place}`,
      version: x.version,
      reason: "explicit",
      status: uses("research") ? "included" : "excluded",
      note: uses("research") ? null : "This prompt doesn't use research.",
      estimate: est(blockChars(researchBlock(x))),
    });
  }
  const sentTurns = new Set(turnsOf(sel));
  for (const turn of s.history) {
    const sent = sentTurns.has(turn.id);
    const words = turn.text.replace(/\s+/g, " ").trim();
    manifest.push({
      id: turn.id,
      type: "message",
      label: `${turn.role === "user" ? "You" : "Answer"}: ${words.length > 60 ? `${words.slice(0, 59)}…` : words}`,
      version: null,
      reason: turn.required ? "explicit" : "history",
      status: sent ? "included" : "dropped",
      note: sent ? null : "No room left; older messages go first.",
      estimate: est(turn.text.length + TURN_OVERHEAD_CHARS),
    });
  }
  if (
    manifest.some(
      (m) =>
        m.status === "dropped" &&
        (m.type === "codex" ||
          m.type === "snippet" ||
          m.type === "outline" ||
          m.type === "message"),
    )
  ) {
    issues.push({
      blocking: false,
      code: "dropped_optional",
      message: "Some optional context did not fit and was left out (see the list).",
    });
  }

  return {
    messages: final.messages,
    manifest,
    issues,
    budget: {
      contextToUse: s.budget.contextToUse,
      source: s.budget.source,
      reservedOutput: s.budget.reservedOutput,
      overhead,
      inputBudget,
      estimate: final.estimate,
    },
  };
}
