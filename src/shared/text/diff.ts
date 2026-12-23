// Paragraph-level comparison of two versions of a scene (MAN-021, RVN-005). A longest
// common subsequence over paragraphs: unchanged paragraphs are shown once, removed ones
// from the first version and added ones from the second. Plenty for "what differs?" in a
// scene (hundreds of paragraphs at most); not a merge tool.

export type DiffPart =
  | { kind: "same"; text: string }
  | { kind: "removed"; text: string }
  | { kind: "added"; text: string };

/** Over this many cells the table would be too large; fall back to "all changed". */
const MAX_CELLS = 4_000_000;

export function diffParagraphs(before: string[], after: string[]): DiffPart[] {
  const n = before.length;
  const m = after.length;
  if (n * m > MAX_CELLS) {
    return [
      ...before.map((text): DiffPart => ({ kind: "removed", text })),
      ...after.map((text): DiffPart => ({ kind: "added", text })),
    ];
  }
  // lengths[i][j] = LCS length of before[i:] and after[j:], stored row by row.
  const width = m + 1;
  const lengths = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * width + j] =
        before[i] === after[j]
          ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
    }
  }
  const parts: DiffPart[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    const a = before[i] ?? "";
    const b = after[j] ?? "";
    if (a === b) {
      parts.push({ kind: "same", text: a });
      i++;
      j++;
    } else if ((lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0)) {
      parts.push({ kind: "removed", text: a });
      i++;
    } else {
      parts.push({ kind: "added", text: b });
      j++;
    }
  }
  for (; i < n; i++) parts.push({ kind: "removed", text: before[i] ?? "" });
  for (; j < m; j++) parts.push({ kind: "added", text: after[j] ?? "" });
  return parts;
}
