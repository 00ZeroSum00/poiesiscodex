import type { Editor } from "@tiptap/core";

/**
 * Puts the cursor back where it was, without scrolling. On touch screens the text isn't
 * focused, so no keyboard opens over what the author came back to read.
 */
export function returnToCursor(editor: Editor, pos: number | undefined): void {
  if (editor.isDestroyed || pos === undefined) return;
  editor.commands.setTextSelection(Math.min(pos, editor.state.doc.content.size));
  if (!window.matchMedia("(pointer: coarse)").matches)
    editor.commands.focus(undefined, { scrollIntoView: false });
}
