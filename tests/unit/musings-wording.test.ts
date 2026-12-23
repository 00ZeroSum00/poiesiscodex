import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { canonicalName, insertedNames, parseTemplate } from "@/shared/prompts/template.ts";

// Snippets are called Musings wherever the author reads the word (P17-01, ADR-136). Code
// names (tables, API paths, identifiers, stored keys) keep "snippet". This reads every
// string, template text and JSX text in the app's source, Help included, and fails on a
// "snippet" that reads as words: JSX text, text with a space, or a capitalised word.

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

/** Text that may say "Snippet": table names in SQL, and the one note in Help about the rename. */
const ALLOWED = [
  /"Snippet(Revision)?"/,
  /x\."snippetId"/,
  /^SnippetRevision$/,
  /called snippets before/i,
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const path = join(dir, d.name);
    if (d.isDirectory()) return d.name === "generated" ? [] : files(path);
    return /\.tsx?$/.test(d.name) ? [path] : [];
  });
}

interface Found {
  where: string;
  text: string;
}

export function visibleSnippetWords(path: string, source: string): Found[] {
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: Found[] = [];
  const check = (node: ts.Node, text: string, jsx: boolean) => {
    if (!/snippet/i.test(text)) return;
    if (!jsx && !/\s/.test(text) && !/^Snippet/.test(text)) return; // a key or identifier
    if (ALLOWED.some((re) => re.test(text))) return;
    const { line } = file.getLineAndCharacterOfPosition(node.getStart());
    found.push({ where: `${relative(ROOT, path)}:${String(line + 1)}`, text: text.trim() });
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      check(node, node.text, false);
    else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node))
      check(node, node.text, false);
    else if (ts.isJsxText(node)) check(node, node.text, true);
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("Musings wording (P17-01)", () => {
  it("shows no “snippet” anywhere the author reads text", () => {
    const found = files(SRC).flatMap((path) =>
      visibleSnippetWords(path, readFileSync(path, "utf8")),
    );
    expect(found).toEqual([]);
  });

  it("the check catches visible text and ignores code names", () => {
    const sample = [
      'const a = "New snippet";',
      "const b = `Snippet: ${x}`;",
      "const c = <p>No snippets yet</p>;",
      'const d = "snippets";',
      'const e = { kind: "snippet" };',
      'const f = sql`SELECT 1 FROM "SnippetRevision"`;',
      "const g = snippet.title;",
    ].join("\n");
    const words = visibleSnippetWords("sample.tsx", sample).map((f) => f.text);
    expect(words).toEqual(["New snippet", "Snippet:", "No snippets yet"]);
  });

  it("reads {{snippets}} in saved prompts as {{musings}}", () => {
    expect(canonicalName("snippets")).toBe("musings");
    expect(canonicalName("codex")).toBe("codex");
    const nodes = parseTemplate("{{#if snippets}}Notes: {{snippets}}{{/if}}");
    expect(nodes[0]).toMatchObject({ type: "if", name: "musings" });
    expect([...insertedNames("{{snippets}} and {{musings}}", () => null)]).toEqual(["musings"]);
  });
});
