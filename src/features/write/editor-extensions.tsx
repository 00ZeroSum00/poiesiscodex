"use client";

import { computePosition, flip, offset, shift } from "@floating-ui/dom";
import { Extension, type Editor, type Range } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import {
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  ReactRenderer,
  type NodeViewProps,
} from "@tiptap/react";
import Suggestion, { type SuggestionProps } from "@tiptap/suggestion";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Trash2, Sparkles } from "lucide-react";
import { forwardRef, useImperativeHandle, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn.ts";
import {
  ManuscriptSection,
  SceneBeat,
  SECTION_COLORS,
  manuscriptExtensions,
} from "@/shared/editor/extensions.ts";
import { LABEL_COLOR_NAME } from "@/shared/schemas/structure.ts";
import { countWords } from "@/shared/text/word-count.ts";

// Browser-only parts of the editor (MAN-002…005, MAN-007/008): node views for beats and
// sections, the "/" command menu, and keyboard shortcuts. The schema itself comes from
// shared/editor/extensions.ts, so what the editor can produce is exactly what the server
// accepts.

const newNodeId = () => crypto.randomUUID();

/** Sent (bubbling) by a beat's AI button; the scene editor opens its AI draft dialog. */
export const AI_BEAT_EVENT = "poiesis:ai-beat";

// ----- Collapsed sections (UI state only, ADR-053) ---------------------------------------

const collapsed = new Set<string>();
const COLLAPSE_KEY = "poiesis.write.collapsedSections";
function loadCollapsed() {
  if (typeof window === "undefined" || collapsed.size > 0) return;
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(COLLAPSE_KEY) ?? "[]");
    if (Array.isArray(stored))
      for (const id of stored) if (typeof id === "string") collapsed.add(id);
  } catch {
    // Ignore unreadable storage.
  }
}
function saveCollapsed() {
  try {
    window.sessionStorage.setItem(COLLAPSE_KEY, JSON.stringify([...collapsed]));
  } catch {
    // Storage full or unavailable: collapsing still works for this page.
  }
}

// ----- Flags shared by beats and sections ------------------------------------------------

function FlagToggles({
  attrs,
  update,
  disabled,
}: {
  attrs: Record<string, unknown>;
  update: (attrs: Record<string, unknown>) => void;
  disabled: boolean;
}) {
  const flags = [
    ["countWords", "Count words"],
    ["export", "Export"],
    ["aiVisible", "Visible to AI"],
  ] as const;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {flags.map(([key, label]) => (
        <label key={key} className="inline-flex items-center gap-1 text-xs text-ink-muted">
          <input
            type="checkbox"
            checked={attrs[key] === true}
            disabled={disabled}
            onChange={(event) => {
              update({ [key]: event.target.checked });
            }}
          />
          {label}
        </label>
      ))}
    </span>
  );
}

// ----- Scene beat -------------------------------------------------------------------------

function BeatView({ node, updateAttributes, deleteNode, editor, selected }: NodeViewProps) {
  const attrs = node.attrs as Record<string, unknown>;
  const instruction = typeof attrs.instruction === "string" ? attrs.instruction : "";
  return (
    <NodeViewWrapper
      data-scene-beat=""
      className={cn(
        "my-4 rounded-[var(--radius-panel)] border border-dashed border-accent bg-accent-wash/60 px-3 py-2 font-sans text-sm not-italic",
        selected && "ring-2 ring-accent",
      )}
      contentEditable={false}
    >
      <div className="flex items-center gap-2">
        <span className="text-xs font-semibold tracking-wide text-accent-strong uppercase">
          Beat
        </span>
        <span className="ml-auto">
          <FlagToggles attrs={attrs} update={updateAttributes} disabled={!editor.isEditable} />
        </span>
        {editor.isEditable && instruction.trim() ? (
          <button
            type="button"
            aria-label="Write this beat with AI"
            title="Write this beat with AI"
            className="rounded p-1 text-accent-strong hover:bg-sunken"
            onClick={(event) => {
              let id = typeof attrs.id === "string" && attrs.id ? attrs.id : "";
              if (!id) {
                id = newNodeId();
                updateAttributes({ id });
              }
              event.currentTarget.dispatchEvent(
                new CustomEvent(AI_BEAT_EVENT, { bubbles: true, detail: { beatId: id } }),
              );
            }}
          >
            <Sparkles size={14} aria-hidden />
          </button>
        ) : null}
        {editor.isEditable ? (
          <button
            type="button"
            aria-label="Delete beat"
            className="rounded p-1 text-ink-muted hover:bg-sunken hover:text-danger"
            onClick={deleteNode}
          >
            <Trash2 size={14} aria-hidden />
          </button>
        ) : null}
      </div>
      <textarea
        aria-label="Beat instruction"
        rows={Math.min(6, Math.max(1, Math.ceil(instruction.length / 70)))}
        value={instruction}
        readOnly={!editor.isEditable}
        placeholder="What happens here? (planning note, not part of the prose)"
        onChange={(event) => {
          updateAttributes({ instruction: event.target.value.slice(0, 4000) });
        }}
        className="mt-1 w-full resize-y rounded border border-control-rule bg-paper px-2 py-1 text-ink"
      />
    </NodeViewWrapper>
  );
}

// ----- Manuscript section ----------------------------------------------------------------

function SectionView({ node, updateAttributes, deleteNode, editor, getPos }: NodeViewProps) {
  loadCollapsed();
  const attrs = node.attrs as Record<string, unknown>;
  const id = typeof attrs.id === "string" ? attrs.id : "";
  const [isCollapsed, setCollapsed] = useState(() => collapsed.has(id));
  const color =
    typeof attrs.color === "string" && (SECTION_COLORS as readonly string[]).includes(attrs.color)
      ? attrs.color
      : "slate";
  const title = typeof attrs.title === "string" ? attrs.title : "";
  const editable = editor.isEditable;
  const unwrap = () => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    editor
      .chain()
      .focus()
      .setTextSelection(pos + 2)
      .lift("manuscriptSection")
      .run();
  };
  const words = countWords(node.textBetween(0, node.content.size, " ", " "));
  const move = (direction: -1 | 1) => {
    const pos = getPos();
    if (typeof pos !== "number") return;
    const { state } = editor;
    const $pos = state.doc.resolve(pos);
    const index = $pos.index();
    const parent = $pos.parent;
    const target = index + direction;
    if (target < 0 || target >= parent.childCount) return;
    const sibling = parent.child(target);
    const tr = state.tr;
    if (direction < 0) {
      tr.delete(pos, pos + node.nodeSize).insert(pos - sibling.nodeSize, node);
    } else {
      tr.insert(pos + node.nodeSize + sibling.nodeSize, node).delete(pos, pos + node.nodeSize);
    }
    editor.view.dispatch(tr.scrollIntoView());
  };
  return (
    <NodeViewWrapper
      as="section"
      data-manuscript-section=""
      className={cn(
        "my-4 rounded-r-[var(--radius-panel)] border-l-4 bg-surface/60 py-1 pr-2 pl-3",
        attrs.export === false && "opacity-90",
      )}
      style={{ borderLeftColor: `var(--label-${color})` }}
    >
      <div
        contentEditable={false}
        className="flex flex-wrap items-center gap-2 py-1 font-sans text-sm not-italic"
      >
        <button
          type="button"
          aria-expanded={!isCollapsed}
          aria-label={isCollapsed ? "Expand section" : "Collapse section"}
          className="rounded p-0.5 text-ink-muted hover:bg-sunken"
          onClick={() => {
            const next = !isCollapsed;
            if (next) collapsed.add(id);
            else collapsed.delete(id);
            saveCollapsed();
            setCollapsed(next);
          }}
        >
          {isCollapsed ? (
            <ChevronRight size={16} aria-hidden />
          ) : (
            <ChevronDown size={16} aria-hidden />
          )}
        </button>
        <input
          aria-label="Section title"
          value={title}
          readOnly={!editable}
          placeholder="Untitled section"
          onChange={(event) => {
            updateAttributes({ title: event.target.value.slice(0, 120) });
          }}
          className="min-w-24 flex-1 rounded border border-transparent bg-transparent px-1 font-medium text-ink hover:border-rule focus:border-rule"
        />
        <select
          aria-label="Section colour"
          value={color}
          disabled={!editable}
          onChange={(event) => {
            updateAttributes({ color: event.target.value });
          }}
          className="h-7 rounded border border-control-rule bg-paper px-1 text-xs"
        >
          {SECTION_COLORS.map((value) => (
            <option key={value} value={value}>
              {LABEL_COLOR_NAME[value]}
            </option>
          ))}
        </select>
        <FlagToggles attrs={attrs} update={updateAttributes} disabled={!editable} />
        <span className="text-xs text-ink-muted tabular-nums" data-testid="section-words">
          {words.toLocaleString()} {words === 1 ? "word" : "words"}
          {attrs.countWords === false ? " (not counted)" : ""}
        </span>
        {editable ? (
          <span className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Move section up"
              className="rounded p-1 text-ink-muted hover:bg-sunken"
              onClick={() => {
                move(-1);
              }}
            >
              <ArrowUp size={14} aria-hidden />
            </button>
            <button
              type="button"
              aria-label="Move section down"
              className="rounded p-1 text-ink-muted hover:bg-sunken"
              onClick={() => {
                move(1);
              }}
            >
              <ArrowDown size={14} aria-hidden />
            </button>
            <button
              type="button"
              className="rounded px-1.5 py-0.5 text-xs text-ink-muted hover:bg-sunken"
              onClick={unwrap}
            >
              Remove section
            </button>
            <button
              type="button"
              aria-label="Delete section and its text"
              className="rounded p-1 text-ink-muted hover:bg-sunken hover:text-danger"
              onClick={deleteNode}
            >
              <Trash2 size={14} aria-hidden />
            </button>
          </span>
        ) : null}
      </div>
      {isCollapsed ? (
        <p contentEditable={false} className="py-1 font-sans text-xs text-ink-muted">
          Collapsed
        </p>
      ) : null}
      <NodeViewContent className={cn(isCollapsed && "hidden")} />
    </NodeViewWrapper>
  );
}

// ----- Slash command menu -----------------------------------------------------------------

export interface SlashItem {
  title: string;
  hint: string;
  keywords: string;
  run: (editor: Editor, range: Range) => void;
}

export function insertBeat(editor: Editor, range?: Range) {
  const chain = editor.chain().focus();
  if (range) chain.deleteRange(range);
  chain.insertContent({ type: "sceneBeat", attrs: { id: newNodeId(), instruction: "" } }).run();
}

export function wrapInSection(editor: Editor, range?: Range) {
  const chain = editor.chain().focus();
  if (range) chain.deleteRange(range);
  if (!chain.wrapIn("manuscriptSection", { id: newNodeId(), title: "New section" }).run()) {
    editor
      .chain()
      .focus()
      .insertContent({
        type: "manuscriptSection",
        attrs: { id: newNodeId(), title: "New section" },
        content: [{ type: "paragraph" }],
      })
      .run();
  }
}

export const SLASH_ITEMS: SlashItem[] = [
  {
    title: "Text",
    hint: "Plain paragraph",
    keywords: "paragraph text body",
    run: (e, r) => e.chain().focus().deleteRange(r).setParagraph().run(),
  },
  {
    title: "Heading",
    hint: "Heading inside the scene",
    keywords: "heading title h2",
    run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 2 }).run(),
  },
  {
    title: "Subheading",
    hint: "Smaller heading",
    keywords: "heading h3 subheading",
    run: (e, r) => e.chain().focus().deleteRange(r).setHeading({ level: 3 }).run(),
  },
  {
    title: "Bulleted list",
    hint: "A simple list",
    keywords: "bullet list unordered",
    run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run(),
  },
  {
    title: "Numbered list",
    hint: "A numbered list",
    keywords: "ordered number list",
    run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run(),
  },
  {
    title: "Quote",
    hint: "Block quotation",
    keywords: "quote blockquote letter",
    run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run(),
  },
  {
    title: "Divider",
    hint: "A break within the scene",
    keywords: "divider rule break hr",
    run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run(),
  },
  {
    title: "Scene beat",
    hint: "Planning note, not prose",
    keywords: "beat note plan instruction",
    run: (e, r) => {
      insertBeat(e, r);
    },
  },
  {
    title: "Section",
    hint: "Named part with its own rules",
    keywords: "section alternative take wrap",
    run: (e, r) => {
      wrapInSection(e, r);
    },
  },
];

interface MenuHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

const SlashMenu = forwardRef<MenuHandle, SuggestionProps<SlashItem>>(
  function SlashMenu(props, ref) {
    const [index, setIndex] = useState(0);
    const [query, setQuery] = useState(props.query);
    if (query !== props.query) {
      setQuery(props.query);
      setIndex(0);
    }
    const items = props.items;
    useImperativeHandle(ref, () => ({
      onKeyDown: (event) => {
        if (items.length === 0) return false;
        if (event.key === "ArrowDown") {
          setIndex((index + 1) % items.length);
          return true;
        }
        if (event.key === "ArrowUp") {
          setIndex((index - 1 + items.length) % items.length);
          return true;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = items[index];
          if (item) props.command(item);
          return true;
        }
        return false;
      },
    }));
    if (items.length === 0) {
      return (
        <div className="rounded-[var(--radius-panel)] border border-rule bg-paper p-2 text-xs text-ink-muted shadow-float">
          No matching block
        </div>
      );
    }
    return (
      <div
        role="listbox"
        aria-label="Insert block"
        className="w-64 rounded-[var(--radius-panel)] border border-rule bg-paper p-1 font-sans shadow-float"
      >
        {items.map((item, i) => (
          <button
            key={item.title}
            type="button"
            role="option"
            aria-selected={i === index}
            className={cn(
              "flex w-full flex-col items-start rounded-[var(--radius-control)] px-2 py-1.5 text-left",
              i === index ? "bg-sunken" : "hover:bg-sunken",
            )}
            onMouseDown={(event) => {
              event.preventDefault();
              props.command(item);
            }}
          >
            <span className="text-sm text-ink">{item.title}</span>
            <span className="text-xs text-ink-muted">{item.hint}</span>
          </button>
        ))}
      </div>
    );
  },
);

function place(element: HTMLElement, rect: (() => DOMRect | null) | null | undefined) {
  const box = rect?.();
  if (!box) return;
  const reference = { getBoundingClientRect: () => box };
  void computePosition(reference, element, {
    placement: "bottom-start",
    strategy: "fixed",
    middleware: [offset(6), flip(), shift({ padding: 8 })],
  }).then(({ x, y }) => {
    Object.assign(element.style, { left: `${String(x)}px`, top: `${String(y)}px` });
  });
}

const SlashCommand = Extension.create({
  name: "slashCommand",
  addProseMirrorPlugins() {
    return [
      Suggestion<SlashItem>({
        editor: this.editor,
        char: "/",
        startOfLine: false,
        allowSpaces: false,
        items: ({ query }) => {
          const q = query.toLowerCase();
          return SLASH_ITEMS.filter((item) =>
            `${item.title} ${item.keywords}`.toLowerCase().includes(q),
          );
        },
        command: ({ editor, range, props }) => {
          (props as SlashItem).run(editor, range);
        },
        render: () => {
          let renderer: ReactRenderer<MenuHandle, SuggestionProps<SlashItem>> | null = null;
          let host: HTMLDivElement | null = null;
          return {
            onStart: (props) => {
              renderer = new ReactRenderer(SlashMenu, { props, editor: props.editor });
              host = document.createElement("div");
              host.style.position = "fixed";
              host.style.zIndex = "60";
              host.appendChild(renderer.element);
              document.body.appendChild(host);
              place(host, props.clientRect);
            },
            onUpdate: (props) => {
              renderer?.updateProps(props);
              if (host) place(host, props.clientRect);
            },
            onKeyDown: ({ event }) => {
              if (event.key === "Escape") {
                host?.remove();
                host = null;
                return true;
              }
              return renderer?.ref?.onKeyDown(event) ?? false;
            },
            onExit: () => {
              host?.remove();
              host = null;
              renderer?.destroy();
              renderer = null;
            },
          };
        },
      }),
    ];
  },
});

// ----- Shortcuts ---------------------------------------------------------------------------

export interface ShortcutHandlers {
  save: () => void;
  nextScene: () => void;
  previousScene: () => void;
}

function shortcuts(handlers: ShortcutHandlers) {
  return Extension.create({
    name: "manuscriptShortcuts",
    addKeyboardShortcuts() {
      return {
        "Mod-s": () => {
          handlers.save();
          return true;
        },
        "Mod-Alt-b": () => {
          insertBeat(this.editor);
          return true;
        },
        "Mod-Shift-h": () => this.editor.chain().focus().toggleHighlight().run(),
        "Mod-Alt-ArrowDown": () => {
          handlers.nextScene();
          return true;
        },
        "Mod-Alt-ArrowUp": () => {
          handlers.previousScene();
          return true;
        },
      };
    },
  });
}

/** The editor's full extension list: the shared schema plus browser behaviour. */
export function clientExtensions(handlers: ShortcutHandlers, placeholder: string) {
  const base = manuscriptExtensions().filter(
    (extension) => extension.name !== SceneBeat.name && extension.name !== ManuscriptSection.name,
  );
  return [
    ...base,
    SceneBeat.extend({ addNodeView: () => ReactNodeViewRenderer(BeatView) }),
    ManuscriptSection.extend({ addNodeView: () => ReactNodeViewRenderer(SectionView) }),
    Placeholder.configure({ placeholder, showOnlyWhenEditable: true }),
    SlashCommand,
    shortcuts(handlers),
  ];
}

export function ShortcutList(): ReactNode {
  const rows: [string, string][] = [
    ["Bold / italic / underline", "Ctrl+B / Ctrl+I / Ctrl+U"],
    ["Highlight", "Ctrl+Shift+H"],
    ["Insert a beat", "Ctrl+Alt+B"],
    ["Insert any block", "Type /"],
    ["Save now", "Ctrl+S"],
    ["Search", "Ctrl+K"],
    ["Next / previous scene", "Ctrl+Alt+↓ / Ctrl+Alt+↑"],
    ["Leave focus mode", "Esc"],
  ];
  return (
    <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs">
      {rows.map(([what, keys]) => (
        <div key={what} className="contents">
          <dt className="text-ink-muted">{what}</dt>
          <dd className="font-mono">{keys}</dd>
        </div>
      ))}
    </dl>
  );
}
