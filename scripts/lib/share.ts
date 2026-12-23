// What `pnpm share:copy` looks for in a copy before it is shared (ADR-153). Pure.
import path from "node:path";

/** Settings, keys, dumps and Word documents (except made-up test files) are never shared. */
export function isPrivateFile(file: string): boolean {
  const name = path.posix.basename(file);
  if (/^\.env(\.|$)/.test(name)) return !name.endsWith(".example");
  if (file.startsWith("tests/fixtures/") && name.endsWith(".docx")) return false;
  return /\.(pem|key|dump|docx?)$/i.test(name);
}

const PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\b[A-Z]:[\\/]{1,2}Users[\\/]{1,2}(?!<|you\b)[\w.-]+/i, "a home-folder path"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\b(?:ghp_|github_pat_)\w{30,}/, "a GitHub token"],
  [/\bAKIA[0-9A-Z]{16}\b/, "a cloud access key"],
];

/** NOTICE.txt without its copyright line, where the owner chose to be named (ADR-154). */
export function withoutCopyrightLine(file: string, text: string): string {
  return file === "NOTICE.txt" ? text.replace(/^Required Notice: Copyright .*$/m, "") : text;
}

/** "line: what", without repeating what was found. */
export function privateFindings(text: string, words: readonly string[]): string[] {
  const found: string[] = [];
  const lower = words.map((word) => word.toLowerCase());
  text.split("\n").forEach((line, index) => {
    const at = String(index + 1);
    const lineLower = line.toLowerCase();
    if (lower.some((word) => lineLower.includes(word))) found.push(`${at}: a private name`);
    for (const [pattern, what] of PATTERNS) if (pattern.test(line)) found.push(`${at}: ${what}`);
  });
  return found;
}

/** Relative links in a Markdown file whose target isn't among `files`. */
export function brokenLinks(file: string, text: string, files: ReadonlySet<string>): string[] {
  const broken = new Set<string>();
  for (const match of text.matchAll(/\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g)) {
    const target = match[1] ?? "";
    if (/^[a-z][a-z+.-]*:|^\//i.test(target)) continue;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
    if (!files.has(resolved)) broken.add(target);
  }
  return [...broken];
}

/** package.json without the commands that need files left out of the copy. */
export function sharedPackage(text: string): string {
  return text.replace(/^\s*"traceability":.*\r?\n/m, "");
}
