import type {
  CheckPreviewDto,
  CheckSceneReason,
  FindingStatus,
  LeftOutDto,
  StoryCheckDto,
  StoryCheckSceneDto,
} from "@/shared/schemas/story-checks.ts";

// What the Checks screen says (REV-008, ADR-149). Kept apart from the screen so the promises can
// be tested: a finding is only ever "possible", and a scene whose answer was missing, cut off,
// unreadable or partly left out is never described as free of contradictions.

export const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Never "contradictions" alone, and never for none: that would be a promise. */
export const possible = (n: number) => count(n, "possible contradiction");

export const REASON_WORDS: Record<CheckSceneReason, string> = {
  unreadable: "the model’s answer could not be read",
  cut_off: "the model’s answer was cut off",
  provider: "the model stopped with an error",
  excluded: "set to never be sent to AI",
  archived: "archived",
  empty: "not written yet",
  nothing_to_compare: "nothing earlier or in the Codex to compare it with",
  gone: "no longer in the novel",
};

export const leftOutTotal = (left: LeftOutDto) =>
  left.quote + left.withdrawn + left.malformed + left.repeated + left.known;

/** Why reports are not in the list, one line for each reason that happened. */
export function leftOutLines(left: LeftOutDto): string[] {
  const lines: [number, string][] = [
    [left.quote, "quoted words that are not in your text"],
    [left.withdrawn, "described no contradiction after all"],
    [left.malformed, "had parts missing"],
    [left.repeated, "repeated another one"],
    [left.known, "already in your list"],
  ];
  return lines.filter(([n]) => n > 0).map(([n, why]) => `${n.toLocaleString()} ${why}`);
}

/** One scene's result. */
export function sceneOutcome(scene: StoryCheckSceneDto): string {
  const kept = scene.found > 0 ? possible(scene.found) : "";
  const left = leftOutTotal(scene.leftOut);
  const dropped = left > 0 ? `${count(left, "report")} left out` : "";
  const why = scene.reason ? REASON_WORDS[scene.reason] : "no reason was given";
  switch (scene.state) {
    case "waiting":
      return "Waiting";
    case "skipped":
      return `Skipped: ${why}`;
    case "not_checked":
      return [`Not checked: ${why}`, kept && `${kept} before that`, dropped]
        .filter(Boolean)
        .join("; ");
    case "checked":
      return [kept, dropped].filter(Boolean).join("; ") || "Checked; the model reported nothing";
  }
}

const PAUSE_WORDS: Record<NonNullable<StoryCheckDto["reason"]>, string> = {
  by_you: "You stopped it.",
  three_failures:
    "Three scenes in a row could not be checked, so it stopped. Look at the reasons below; another model may do better.",
  model_unavailable: "The model can’t be used now.",
  interrupted:
    "PoiesisCodex closed twice while it was running, so it waits for you. If the computer shut down or overheated, let it cool first and check fewer scenes at a time.",
  error: "Something went wrong, so it stopped.",
};

/** Why a check is waiting; the model's or program's own words come after ours. */
export const pauseText = (check: Pick<StoryCheckDto, "reason" | "detail">) =>
  [check.reason ? PAUSE_WORDS[check.reason] : "", check.detail ?? ""].filter(Boolean).join(" ");

/** Scenes with something to ask the model, and how many of them are done. */
export const progressOf = ({ counts }: StoryCheckDto) => ({
  done: counts.checked + counts.notChecked,
  total: counts.total - counts.skipped,
});

/** The result of a whole check in one or two sentences. */
export function checkOutcome(check: StoryCheckDto): string {
  const { checked, notChecked } = check.counts;
  const left = leftOutTotal(check.leftOut);
  if (checked === 0) {
    if (check.found > 0) return `${possible(check.found)}. No scene could be checked completely.`;
    return "No scene could be checked, so this says nothing about your story.";
  }
  const within = `in ${count(checked, "checked scene")}`;
  const rest =
    notChecked > 0 ? ` ${count(notChecked, "scene")} could not be checked completely.` : "";
  if (check.found > 0) return `${possible(check.found)} added to your list.${rest}`;
  if (left > 0) return `Nothing new to list ${within}; ${count(left, "report")} left out.${rest}`;
  return `The model reported nothing ${within}. It can miss things.${rest}`;
}

/** Rough on purpose: the pace of the scenes so far. */
export function timeLeft(seconds: number): string {
  if (seconds < 60) return "less than a minute left";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${count(minutes, "minute")} left`;
  const hours = Math.floor(minutes / 60);
  const rest = Math.round((minutes % 60) / 5) * 5;
  if (rest === 60) return `about ${count(hours + 1, "hour")} left`;
  return `about ${count(hours, "hour")}${rest > 0 ? ` ${String(rest)} minutes` : ""} left`;
}

/** What will be asked, before it starts. */
export function previewSummary(preview: CheckPreviewDto): string {
  const going = preview.scenes.filter((s) => s.skipped === null).length;
  const skipped = preview.scenes.length - going;
  return `${count(going, "scene")} in ${count(preview.requests, "request")} to ${preview.model.name}.${
    skipped > 0 ? ` ${count(skipped, "scene")} will be skipped.` : ""
  }`;
}

export const STATUS_WORDS: Record<FindingStatus, string> = {
  open: "Not decided",
  to_fix: "To fix",
  dismissed: "Dismissed",
  resolved: "Resolved",
};

export const CERTAINTY_WORDS = {
  certain: "The model was certain",
  likely: "The model was fairly sure",
  unsure: "The model was unsure",
} as const;

const MAX_FIND = 160;

/**
 * Text that finds a quoted passage in the editor: its longest paragraph, because a search there
 * stays within one, and not more than an address comfortably holds.
 */
export function findable(quote: string): string {
  const longest = quote
    .split(/\n+/)
    .map((line) => line.trim())
    .reduce((best, line) => (line.length > best.length ? line : best), "");
  if (longest.length <= MAX_FIND) return longest;
  const cut = longest.slice(0, MAX_FIND);
  const space = cut.lastIndexOf(" ");
  // Without spaces to stop at (Chinese, Japanese), at least no character is cut in half.
  return space > MAX_FIND / 2 ? cut.slice(0, space) : cut.replace(/[\ud800-\udbff]$/, "");
}
