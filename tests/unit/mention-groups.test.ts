import { describe, expect, it } from "vitest";
import { groupMentions } from "@/shared/codex/mention-groups.ts";
import type { MentionDto, ScenePlaceDto } from "@/shared/schemas/codex.ts";

// The Mentions tab's grouping (P17-05, CDX-022): book → act → chapter → scene in the order the
// server sends (story order), then mentions without a place.

const place = (book: string | null, act: string, chapter: string, scene: string, order: number) =>
  ({
    book: book ? { id: book, label: `Book · ${book}` } : null,
    act: { id: act, label: act },
    chapter: { id: chapter, label: chapter },
    scene: { id: scene, label: scene },
    order,
    archived: false,
  }) satisfies ScenePlaceDto;

const mention = (p: ScenePlaceDto | null, sourceType: MentionDto["sourceType"] = "scene") =>
  ({
    sourceType,
    sourceId: p?.scene.id ?? "musing",
    sceneId: p?.scene.id ?? null,
    novelId: "n",
    label: p ? p.scene.label : "Musing: Notes",
    place: p,
    excerpt: "[[Mira]]",
    occurrence: 0,
    candidate: false,
    candidates: [],
  }) satisfies MentionDto;

describe("groupMentions", () => {
  it("nests book, act, chapter and scene, keeping order, and puts the rest after", () => {
    const s1 = place("b1", "Act I", "Ch 1", "S1", 0);
    const s2 = place("b1", "Act I", "Ch 1", "S2", 1);
    const s3 = place("b1", "Act II", "Ch 2", "S3", 2);
    const s4 = place("b2", "Act I'", "Ch 1'", "S4", 3);
    const groups = groupMentions([
      mention(s1),
      mention(s1),
      mention(s1, "summary"),
      mention(s2),
      mention(s3),
      mention(s4),
      mention(null, "snippet"),
    ]);
    expect(
      groups.books.map((b) => [
        b.book?.id,
        b.acts.map((a) => [
          a.act.label,
          a.chapters.map((c) => [
            c.chapter.label,
            c.scenes.map((s) => [s.place.scene.label, s.mentions.length]),
          ]),
        ]),
      ]),
    ).toEqual([
      [
        "b1",
        [
          [
            "Act I",
            [
              [
                "Ch 1",
                [
                  ["S1", 3],
                  ["S2", 1],
                ],
              ],
            ],
          ],
          ["Act II", [["Ch 2", [["S3", 1]]]]],
        ],
      ],
      ["b2", [["Act I'", [["Ch 1'", [["S4", 1]]]]]]],
    ]);
    expect(groups.elsewhere.map((m) => m.label)).toEqual(["Musing: Notes"]);
  });

  it("has no book level in a single book, and nothing to group when there is no place", () => {
    const groups = groupMentions([mention(place(null, "A", "C", "S", 0))]);
    expect(groups.books).toHaveLength(1);
    expect(groups.books[0]?.book).toBeNull();
    expect(groupMentions([mention(null, "entry")])).toEqual({
      books: [],
      elsewhere: [expect.objectContaining({ sourceType: "entry" })],
    });
  });
});
