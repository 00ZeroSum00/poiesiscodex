import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorRules } from "@/features/codex/codex-context.tsx";
import { detectMentions, type FoundMention } from "@/shared/codex/mentions.ts";
import { BLOCK_BREAK, included } from "@/shared/text/word-count.ts";

// Codex mentions in the manuscript editor (CDX-009/010): the same detector and the same
// text as the server's index (prose plus counted beats, one line per block), so the
// highlights, the counts and "jump to the n-th mention" agree. Highlighting never changes
// the document. Ctrl/⌘+click (or a plain click when read-only) opens the entry.

export const codexMentionsKey = new PluginKey<DecorationSet>("codexMentions");

interface Indexed {
  text: string;
  /** Document position of each character; null for characters with no place in the text. */
  positions: (number | null)[];
}

/** Mirrors `proseText(doc, { purpose: "words" })`, keeping each character's position. */
export function indexDoc(doc: PMNode): Indexed {
  const chars: string[] = [];
  const positions: (number | null)[] = [];
  const walk = (node: PMNode, at: number) => {
    const name = node.type.name;
    if (!included({ type: name, attrs: node.attrs }, { purpose: "words" })) return;
    if (node.isText) {
      const text = node.text ?? "";
      for (let i = 0; i < text.length; i++) {
        chars.push(text.charAt(i));
        positions.push(at + i);
      }
    } else if (name === "hardBreak") {
      chars.push("\n");
      positions.push(null);
    } else if (name === "sceneBeat") {
      const instruction = typeof node.attrs.instruction === "string" ? node.attrs.instruction : "";
      for (let i = 0; i < instruction.length; i++) {
        chars.push(instruction.charAt(i));
        positions.push(null);
      }
    }
    node.forEach((child, offset) => {
      walk(child, at + 1 + offset);
    });
    if (BLOCK_BREAK.has(name)) {
      chars.push("\n");
      positions.push(null);
    }
  };
  doc.forEach((child, offset) => {
    walk(child, offset);
  });
  return { text: chars.join(""), positions };
}

interface Located extends FoundMention {
  from: number;
  to: number;
}

export function locateMentions(doc: PMNode, rules: EditorRules | null): Located[] {
  if (!rules || rules.rules.length === 0) return [];
  const { text, positions } = indexDoc(doc);
  const out: Located[] = [];
  for (const mention of detectMentions(text, rules.rules)) {
    const from = positions[mention.start];
    const last = positions[mention.end - 1];
    if (from === null || from === undefined || last === null || last === undefined) continue;
    out.push({ ...mention, from, to: last + 1 });
  }
  return out;
}

/** The n-th (0-based) mention of an entry, counted like the server (shared names excluded). */
export function findMention(
  doc: PMNode,
  rules: EditorRules | null,
  entryId: string,
  occurrence: number,
): { from: number; to: number } | null {
  const own = locateMentions(doc, rules).filter(
    (mention) => mention.entryIds.length === 1 && mention.entryIds[0] === entryId,
  );
  return own[occurrence] ?? own[0] ?? null;
}

function build(doc: PMNode, rules: EditorRules | null): DecorationSet {
  if (!rules) return DecorationSet.empty;
  const decorations = locateMentions(doc, rules).map((mention) => {
    const names = mention.entryIds.map((id) => rules.entries[id]?.name ?? "Codex entry");
    const first = rules.entries[mention.entryIds[0] ?? ""];
    const candidate = mention.entryIds.length > 1;
    return Decoration.inline(mention.from, mention.to, {
      class: candidate ? "codex-mention codex-mention-candidate" : "codex-mention",
      "data-entry-ids": mention.entryIds.join(" "),
      title: candidate ? `Could be ${names.join(" or ")}` : `${names[0] ?? ""} (Codex)`,
      ...(first?.color && !candidate
        ? { style: `--mention-color: var(--label-${first.color})` }
        : {}),
    });
  });
  return DecorationSet.create(doc, decorations);
}

interface CodexMentionsStorage {
  rules: EditorRules | null;
  onOpen: ((entryId: string) => void) | null;
}

declare module "@tiptap/core" {
  interface Storage {
    codexMentions: CodexMentionsStorage;
  }
}

/** Gives an editor the newest rules and open handler, and recomputes its highlights. */
export function setMentionContext(
  editor: Editor | null,
  rules: EditorRules | null,
  onOpen: ((entryId: string) => void) | null,
): void {
  if (!editor || editor.isDestroyed) return;
  editor.storage.codexMentions.rules = rules;
  editor.storage.codexMentions.onOpen = onOpen;
  editor.view.dispatch(editor.state.tr.setMeta(codexMentionsKey, true));
}

export const CodexMentions = Extension.create<object, CodexMentionsStorage>({
  name: "codexMentions",
  addStorage() {
    return { rules: null, onOpen: null };
  },
  addProseMirrorPlugins() {
    const storage = this.storage;
    return [
      new Plugin<DecorationSet>({
        key: codexMentionsKey,
        state: {
          init: (_, state) => build(state.doc, storage.rules),
          apply: (tr, old, _before, state) =>
            tr.docChanged || tr.getMeta(codexMentionsKey) ? build(state.doc, storage.rules) : old,
        },
        props: {
          decorations: (state) => codexMentionsKey.getState(state),
          handleClick: (view, _pos, event) => {
            const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
              "[data-entry-ids]",
            );
            if (!target) return false;
            if (view.editable && !(event.ctrlKey || event.metaKey)) return false;
            const id = target.dataset.entryIds?.split(" ")[0];
            if (!id || !storage.onOpen) return false;
            storage.onOpen(id);
            return true;
          },
        },
      }),
    ];
  },
});
