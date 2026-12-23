import { createHash } from "node:crypto";
import { splitText, tokensFor } from "@/server/ai/checks/requests.ts";

// The passages search by meaning works with (ADR-150). Pure: the same text always gives the same
// passages, so a stored vector is matched to the text of today by its hash.

/** Whole paragraphs are put together up to about this size, which every embedding model takes. */
const TARGET_TOKENS = 260;
const MOST_TOKENS = 400;

export interface MeaningPassage {
  text: string;
  /** The paragraphs it covers: from (included) to (not included). */
  from: number;
  to: number;
}

export function passagesOf(paragraphs: readonly string[]): MeaningPassage[] {
  const out: MeaningPassage[] = [];
  let current: MeaningPassage | null = null;
  let size = 0;
  const close = () => {
    if (current) out.push(current);
    current = null;
    size = 0;
  };
  paragraphs.forEach((text, i) => {
    const tokens = tokensFor(text);
    if (tokens > MOST_TOKENS) {
      close();
      for (const piece of splitText(text, TARGET_TOKENS)) {
        out.push({ text: piece, from: i, to: i + 1 });
      }
      return;
    }
    if (current && size + tokens > TARGET_TOKENS) close();
    current = current
      ? { text: `${current.text}\n${text}`, from: current.from, to: i + 1 }
      : { text, from: i, to: i + 1 };
    size += tokens;
  });
  close();
  return out;
}

/** Recognises a passage, with the name it stands under (an entry's or a musing's). */
export const passageHash = (title: string, text: string) =>
  createHash("sha256").update(`${title}\n${text}`).digest("base64url").slice(0, 24);
