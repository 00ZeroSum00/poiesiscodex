import type { TabPlace } from "@/shared/tabs.ts";

// Where the reader is in a text: the paragraph at the top of the view and how far into it, not
// a height in pixels. The same words sit at another height when the column is wider, the
// window is resized or the font changes (ADR-151).

/** The first line of the text that is in view. `text` is the editor's element. */
export function placeInText(
  text: HTMLElement,
  scroller: HTMLElement,
): Pick<TabPlace, "top" | "block"> {
  const edge = scroller.getBoundingClientRect().top;
  const start = text.getBoundingClientRect().top;
  // Above the text (its title is in view): the distance is all there is.
  if (edge <= start) return { top: Math.round(edge - start) };
  const blocks = text.children;
  // Paragraphs are in order, so the one at the edge is found by halving.
  let [low, high] = [0, blocks.length - 1];
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((blocks[middle]?.getBoundingClientRect().bottom ?? 0) > edge) high = middle;
    else low = middle + 1;
  }
  const box = blocks[low]?.getBoundingClientRect();
  if (!box) return { top: Math.round(edge - start) };
  const part = box.height > 0 ? (edge - box.top) / box.height : 0;
  return { block: low, top: Math.round(part * 1000) / 1000 };
}

/** The scroll position that shows a place again, or null while the text isn't laid out. */
export function scrollToPlace(
  text: HTMLElement,
  scroller: HTMLElement,
  place: TabPlace,
): number | null {
  const offset = (element: Element) =>
    element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  if (place.block === undefined) return offset(text) + (place.top ?? 0);
  // The text may have become shorter since: then its last paragraph.
  const block = text.children[Math.min(place.block, text.children.length - 1)];
  if (!block) return null;
  return offset(block) + (place.top ?? 0) * block.getBoundingClientRect().height;
}
