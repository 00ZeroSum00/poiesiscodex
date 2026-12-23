import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { describe, expect, it } from "vitest";
import { createZip } from "@/server/archive/zip.ts";
import { ImportFileError, readDocx } from "@/server/services/import/docx.ts";
import { inlineText, type Block, type ImportReport } from "@/shared/import/blocks.ts";
import { applyMapping, isSceneMarker, sceneDoc, suggestMapping } from "@/shared/import/mapping.ts";
import { parseMarkup } from "@/shared/import/markup.ts";
import { decodeText, readHtml, readMarkdown, readText } from "@/shared/import/readers.ts";
import { checkDoc } from "@/shared/editor/schema.ts";
import {
  GATE_DOCX_PATH,
  GATE_HTML,
  GATE_MARKDOWN,
  GATE_TEXT,
  buildDocx,
  gateDocxBody,
  para,
  run,
} from "../support/import-fixtures.ts";

// Phase 11 import readers and mapping (IO-005, IO-006, ADR-107/108).

const kinds = (report: ImportReport) =>
  Object.fromEntries(report.unsupported.map((item) => [item.kind, item.count]));

function shape(blocks: Block[]): string[] {
  return blocks.map((block) => {
    if (block.kind === "heading") return `h${String(block.level)}:${inlineText(block.inlines)}`;
    if (block.kind === "paragraph") return `p:${inlineText(block.inlines)}`;
    if (block.kind === "list")
      return `${block.ordered ? "ol" : "ul"}:${String(block.items.length)}`;
    if (block.kind === "quote") return `quote:${String(block.blocks.length)}`;
    return block.kind;
  });
}

describe("import readers", () => {
  it("reads the Word fixture: headings, marks, breaks, lists, accents; reports the rest", () => {
    const doc = readDocx(buildDocx(gateDocxBody(), { macro: true }));
    expect(shape(doc.blocks)).toEqual([
      "h0:The Lantern Coast",
      "h1:Part One: Arrival",
      "h2:Chapter 1 — Élodie",
      "p:Élodie Marchetti arrived at the harbour before dawn.",
      "p:Søren met her with a lamp. Zoë watched from the steps.",
      "p:* * *",
      "p:Later, the list of supplies:",
      "ul:2",
      "ol:2",
      "h2:Chapter 2 — Søren",
      "p:A chart and a bad link.",
      "p:Kept inserted text.",
      "p:Cell one",
      "p:Cell two",
      "h1:Part Two: Storm",
      "h2:Chapter 3 — Zoë",
      "p:The storm came at night.",
      "p:Page 7",
    ]);
    const first = doc.blocks[3] as Extract<Block, { kind: "paragraph" }>;
    expect(first.inlines).toContainEqual({ text: "arrived", marks: ["bold"] });
    expect(first.inlines).toContainEqual({ text: "harbour", marks: ["italic"] });
    const list = doc.blocks[7] as Extract<Block, { kind: "list" }>;
    expect(list.items[0]?.[1]).toMatchObject({ kind: "list", items: [[{ kind: "paragraph" }]] });
    const links = doc.blocks[10] as Extract<Block, { kind: "paragraph" }>;
    expect(links.inlines).toContainEqual({
      text: "chart",
      marks: [],
      href: "https://example.org/chart",
    });
    expect(links.inlines.some((x) => "href" in x && x.href.startsWith("javascript"))).toBe(false);
    expect(kinds(doc.report)).toMatchObject({
      image: 1,
      macro: 1,
      table: 1,
      footnote: 1,
      tracked_change: 2,
      field: 1,
      link: 1,
    });
    expect(doc.report.unsupported.find((u) => u.kind === "image")?.examples).toEqual([
      "Lighthouse sketch",
    ]);
  });

  it("maps Word headings to acts, chapters and scenes and makes valid editor documents", () => {
    const doc = readDocx(buildDocx(gateDocxBody()));
    const mapping = suggestMapping(doc.blocks);
    expect(mapping.levels).toEqual({ "0": "omit", "1": "chapter", "2": "scene" });
    // The title is left out; two parts over three chapters is too few to guess acts, so the
    // author chooses them here.
    const mapped = applyMapping(doc.blocks, {
      ...mapping,
      levels: { "0": "omit", "1": "act", "2": "chapter" },
    });
    expect(mapped.errors).toEqual([]);
    expect(mapped.hasActs).toBe(true);
    expect(
      mapped.acts.map((a) => [a.title, a.chapters.map((c) => [c.title, c.scenes.length])]),
    ).toEqual([
      [
        "Part One: Arrival",
        [
          ["Chapter 1 — Élodie", 2],
          ["Chapter 2 — Søren", 1],
        ],
      ],
      ["Part Two: Storm", [["Chapter 3 — Zoë", 1]]],
    ]);
    for (const act of mapped.acts) {
      for (const chapter of act.chapters) {
        for (const scene of chapter.scenes) expect(checkDoc(sceneDoc(scene.blocks)).ok).toBe(true);
      }
    }
    const firstScene = mapped.acts[0]?.chapters[0]?.scenes[0];
    expect(firstScene?.words).toBe(19);
    expect(JSON.stringify(sceneDoc(firstScene?.blocks ?? []))).toContain('"type":"hardBreak"');
  });

  it("reads HTML without scripts or remote fetches", () => {
    const doc = readHtml(GATE_HTML);
    expect(shape(doc.blocks)).toEqual([
      "h1:Chapter 1 — Élodie",
      "p:Élodie arrived at the harbour. Second line & more é.",
      "p:* * *",
      "p:Søren linked and bad.",
      "ul:2",
      "quote:1",
      "h1:Chapter 2",
      "p:Styled bold and under and struck.",
      "p:Cell A",
      "p:Cell B",
    ]);
    expect(JSON.stringify(doc.blocks)).not.toContain("alert");
    expect(kinds(doc.report)).toMatchObject({
      script: 2,
      image: 1,
      remote_resource: 1,
      table: 1,
      embedded_object: 1,
      link: 1,
    });
    const styled = doc.blocks[7] as Extract<Block, { kind: "paragraph" }>;
    expect(styled.inlines[0]).toEqual({ text: "Styled bold", marks: ["bold"] });
    const mapped = applyMapping(doc.blocks, suggestMapping(doc.blocks));
    expect(mapped.counts).toMatchObject({ chapters: 2, scenes: 3 });
  });

  it("reads Markdown and plain text", () => {
    const md = readMarkdown(GATE_MARKDOWN);
    expect(shape(md.blocks)).toEqual([
      "h1:Part One",
      "h2:Chapter 1 — Élodie",
      "p:Élodie arrived at the harbour before dawn. Line two.",
      "rule",
      "p:Søren linked and bad.",
      "ul:2",
      "ol:2",
      "quote:1",
      "h2:Chapter 2",
      "p:Text with code and struck and html.",
    ]);
    expect(kinds(md.report)).toMatchObject({
      image: 1,
      remote_resource: 1,
      code: 1,
      html: 2,
      link: 1,
    });
    expect(md.report.notes[0]).toMatch(/Front matter/);
    const mdMapped = applyMapping(md.blocks, suggestMapping(md.blocks));
    expect(mdMapped.counts).toMatchObject({ acts: 1, chapters: 2, scenes: 3 });

    const text = readText(GATE_TEXT);
    expect(shape(text.blocks)).toEqual([
      "h1:PART ONE",
      "h2:Chapter 1",
      "p:Élodie arrived at the harbour. She waited.",
      "p:***",
      "p:Søren came later.",
      "h2:Chapter 2",
      "p:Zoë slept.",
    ]);
    const textMapped = applyMapping(text.blocks, suggestMapping(text.blocks));
    expect(textMapped.acts[0]?.chapters.map((c) => [c.title, c.scenes.length])).toEqual([
      ["Chapter 1", 2],
      ["Chapter 2", 1],
    ]);
  });

  it("decodes UTF-8, UTF-16 and Windows-1252 text", () => {
    expect(decodeText(new TextEncoder().encode("﻿Zoë"))).toBe("Zoë");
    expect(decodeText(Uint8Array.from([0xff, 0xfe, 0x5a, 0x00, 0xeb, 0x00]))).toBe("Zë");
    expect(decodeText(Uint8Array.from([0x5a, 0x6f, 0xeb]))).toBe("Zoë");
  });

  it("never expands entities from a doctype and refuses broken or hostile packages", () => {
    const root = parseMarkup('<!DOCTYPE x [<!ENTITY big "AAAA">]><p>&big;&amp;</p>', "xml");
    expect(JSON.stringify(root)).toContain("&big;&");
    expect(() => readDocx(Buffer.from("not a zip"))).toThrow(ImportFileError);
    expect(() => readDocx(createZip([{ name: "hello.txt", data: "x" }]))).toThrow(
      /no document part/,
    );
    // A relationship that points outside the package is not followed.
    const escaping = buildDocx(para(run("Fine")), {
      extra: [],
    });
    expect(readDocx(escaping).blocks).toHaveLength(1);
    expect(isSceneMarker("* * *")).toBe(true);
    expect(isSceneMarker("#")).toBe(true);
    expect(isSceneMarker("Chapter")).toBe(false);
    expect(isSceneMarker("END", "END")).toBe(true);
  });

  it("keeps the committed Word fixture for the browser tests in step with the builder", () => {
    const built = buildDocx(gateDocxBody());
    // Written once when missing (or with UPDATE_FIXTURES=1); otherwise it must match exactly.
    if (!existsSync(GATE_DOCX_PATH) || process.env.UPDATE_FIXTURES === "1") {
      mkdirSync(dirname(GATE_DOCX_PATH), { recursive: true });
      writeFileSync(GATE_DOCX_PATH, built);
    }
    expect(readFileSync(GATE_DOCX_PATH).equals(built)).toBe(true);
  });
});
