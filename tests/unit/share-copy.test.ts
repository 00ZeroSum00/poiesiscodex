// `pnpm share:copy` (ADR-153): what may not leave with a shared copy of the source.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  brokenLinks,
  isPrivateFile,
  privateFindings,
  sharedPackage,
  withoutCopyrightLine,
} from "../../scripts/lib/share.ts";

const root = path.resolve(import.meta.dirname, "../..");

describe("checking a shared copy", () => {
  it("refuses settings, keys, dumps and Word documents, but not the example settings", () => {
    for (const file of [".env", ".env.production", "a/b.pem", "x.key", "db.dump", "docs/r/A.docx"])
      expect(isPrivateFile(file), file).toBe(true);
    for (const file of [
      ".env.example",
      ".env.production.example",
      "src/env.ts",
      "tests/fixtures/import/a.docx",
    ])
      expect(isPrivateFile(file), file).toBe(false);
  });

  it("finds names, home folders and keys, and says where without repeating them", () => {
    const home = ["C:", "Users", "someone", "books"].join("\\");
    const text = [
      "fine",
      "by SomeOne@Example.test",
      `cd ${home}`,
      ["-----BEGIN PRIVATE", "KEY-----"].join(" "),
    ];
    const found = privateFindings(text.join("\n"), ["someone@example.test"]);
    expect(found).toEqual(["2: a private name", "3: a home-folder path", "4: a private key"]);
    expect(privateFindings("cd C:\\Users\\<you>\\PoiesisCodex", ["someone"])).toEqual([]);
  });

  it("allows the copyright holder's name in NOTICE.txt's copyright line only", () => {
    const notice = "Required Notice: Copyright 2026 Ada Author\nWritten by Ada Author\n";
    const check = (file: string) => privateFindings(withoutCopyrightLine(file, notice), ["ada"]);
    expect(check("NOTICE.txt")).toEqual(["2: a private name"]);
    expect(check("docs/NOTICE.txt")).toHaveLength(2);
  });

  it("finds links to files that were left out", () => {
    const files = new Set(["README.md", "docs/A.md"]);
    const text =
      "[a](A.md#part) [up](../README.md) [web](https://example.test/x) [here](#x) [b](B.md)";
    expect(brokenLinks("docs/C.md", text, files)).toEqual(["B.md"]);
  });

  it("leaves a valid package.json without the command that needs private records", () => {
    const text = readFileSync(path.join(root, "package.json"), "utf8");
    const { scripts } = JSON.parse(sharedPackage(text)) as { scripts: Record<string, string> };
    expect(scripts.traceability).toBeUndefined();
    expect(scripts["prod:setup"]).toBe("node scripts/prod-setup.ts");
  });

  it("marks the planning records and reference documents as left out", () => {
    const attributes = readFileSync(path.join(root, ".gitattributes"), "utf8");
    for (const file of [
      "/docs/reference",
      "/docs/ENVIRONMENT.md",
      "/docs/PROGRESS.md",
      "/CLAUDE.md",
    ])
      expect(attributes).toContain(`${file} export-ignore`);
  });
});
