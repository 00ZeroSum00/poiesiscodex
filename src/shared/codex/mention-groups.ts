import type { MentionDto, ScenePlaceDto } from "@/shared/schemas/codex.ts";

// The Mentions tab's grouping (P17-05, CDX-022): scene text and summaries by book (in a
// series), act, chapter and scene, in the story order the server sends; musings, Codex text
// and anything without a place after them. Pure, so the server's order is kept and tested.

export interface MentionSceneGroup {
  place: ScenePlaceDto;
  mentions: MentionDto[];
}
export interface MentionChapterGroup {
  chapter: ScenePlaceDto["chapter"];
  scenes: MentionSceneGroup[];
}
export interface MentionActGroup {
  act: ScenePlaceDto["act"];
  chapters: MentionChapterGroup[];
}
export interface MentionBookGroup {
  book: ScenePlaceDto["book"];
  acts: MentionActGroup[];
}
export interface MentionGroups {
  books: MentionBookGroup[];
  elsewhere: MentionDto[];
}

/** Groups consecutive mentions of the same book, act, chapter and scene. */
export function groupMentions(mentions: readonly MentionDto[]): MentionGroups {
  const books: MentionBookGroup[] = [];
  const elsewhere: MentionDto[] = [];
  for (const mention of mentions) {
    const place = mention.place;
    if (!place) {
      elsewhere.push(mention);
      continue;
    }
    let book = books[books.length - 1];
    if (!book || (book.book?.id ?? null) !== (place.book?.id ?? null)) {
      book = { book: place.book, acts: [] };
      books.push(book);
    }
    let act = book.acts[book.acts.length - 1];
    if (!act || act.act.id !== place.act.id) {
      act = { act: place.act, chapters: [] };
      book.acts.push(act);
    }
    let chapter = act.chapters[act.chapters.length - 1];
    if (!chapter || chapter.chapter.id !== place.chapter.id) {
      chapter = { chapter: place.chapter, scenes: [] };
      act.chapters.push(chapter);
    }
    let scene = chapter.scenes[chapter.scenes.length - 1];
    if (!scene || scene.place.scene.id !== place.scene.id) {
      scene = { place, mentions: [] };
      chapter.scenes.push(scene);
    }
    scene.mentions.push(mention);
  }
  return { books, elsewhere };
}
