import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown, safeHref } from "@/shared/text/markdown-lite.ts";

// Safe rendering of AI answers (ADR-099, WSH-005): structure only, no HTML, only http(s) links.

describe("markdown-lite", () => {
  it("reads headings, lists, quotes, code and paragraphs", () => {
    const blocks = parseMarkdown(
      "# Ideas\n\n- one\n- **two**\n\n1. first\n2) second\n\n> a quote\n\n```\n<script>x</script>\n```\nPlain *text* and `code`.\n---",
    );
    expect(blocks.map((b) => b.type)).toEqual([
      "heading",
      "list",
      "list",
      "quote",
      "code",
      "paragraph",
      "rule",
    ]);
    expect(blocks[4]).toEqual({ type: "code", text: "<script>x</script>" });
    expect(blocks[2]).toMatchObject({ ordered: true });
  });

  it("keeps HTML as text and makes only http(s) links", () => {
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([
      { type: "text", text: "<img src=x onerror=alert(1)>" },
    ]);
    expect(parseInline("[ok](https://example.test/a)")).toEqual([
      { type: "link", href: "https://example.test/a", children: [{ type: "text", text: "ok" }] },
    ]);
    expect(parseInline("[bad](javascript:alert(1))")).toEqual([
      { type: "text", text: "bad" },
      { type: "text", text: " (javascript:alert(1)" },
      { type: "text", text: ")" },
    ]);
    expect(safeHref("data:text/html,hi")).toBeNull();
    expect(safeHref("HTTP://example.test")).toBe("http://example.test/");
  });

  it("handles unclosed marks and deep nesting as text", () => {
    expect(parseInline("2 * 3 = 6 and **open")).toEqual([
      { type: "text", text: "2 * 3 = 6 and **open" },
    ]);
    expect(parseMarkdown("")).toEqual([]);
  });
});
