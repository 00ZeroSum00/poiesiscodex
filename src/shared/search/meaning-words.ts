import { count } from "@/shared/review/check-words.ts";
import type {
  MeaningCoverage,
  MeaningResultDto,
  MeaningStatusDto,
} from "@/shared/schemas/meaning.ts";

// The wording of search by meaning (ADR-150), in one place.

/** Above the results: how many, and what their order means. */
export function meaningSummary(result: MeaningResultDto): string {
  if (result.state === "off") {
    return result.scope === "novel"
      ? "Search by meaning is off for this novel."
      : "Search by meaning is off for the novels here. It is switched on in a novel’s settings.";
  }
  if (result.total === 0) return "There is no text here that AI may read.";
  if (result.done === 0) return "Nothing can be found yet: the texts are still being read.";
  if (result.hits.length === 0) return "Nothing found.";
  return `The ${count(result.hits.length, "closest text")}, closest first. The last ones may have little to do with it.`;
}

/** What a search leaves out at the moment; null when it covers everything. */
export function meaningStatusLine(result: MeaningResultDto): string | null {
  if (result.state === "off") return null;
  const missing = result.total - result.done - result.unreadable;
  const parts = [
    missing > 0 && result.done > 0
      ? `Not complete yet: ${count(missing, "text")} of ${String(result.total)} new or changed.`
      : "",
    result.unreadable > 0 ? `${count(result.unreadable, "text")} could not be read.` : "",
    result.novelsOff > 0
      ? `${count(result.novelsOff, "novel")} not searched: switched off there.`
      : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" ") : null;
}

const progress = ({ done, total }: MeaningCoverage) =>
  `${String(done)} of ${count(total, "text")} ready`;

/** In settings: what the index is doing. */
export function meaningState(status: MeaningStatusDto): string {
  switch (status.state) {
    case "off":
      return "Off.";
    case "ready":
      return status.total === 0
        ? "There is no text yet that AI may read."
        : `Ready: ${count(status.done, "text")} can be found.`;
    case "indexing":
      return `Reading: ${progress(status)}. You can go on writing.`;
    case "waiting":
      return `${progress(status)}. Waiting until the other AI task is finished.`;
    case "retrying":
      return `${progress(status)}. The model didn’t work, so this is tried again later.`;
    case "paused":
      return status.pausedBy === "interrupted"
        ? `${progress(status)}. The app stopped twice during this work, so it waits for you. If the computer shut down, let it cool first.`
        : `${progress(status)}. Paused.`;
  }
}
