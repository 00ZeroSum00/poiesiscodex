"use client";

import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { Bold, Heading2, Italic, List, ListOrdered, Quote } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "@/components/ui/cn.ts";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { noteExtensions } from "@/shared/editor/extensions.ts";
import { asEditorContent, type DocJson } from "@/shared/editor/schema.ts";

// A rich-text note (entry descriptions, research, snippets): formatting only, no beats or
// sections (ADR-057). The parent decides how changes are saved.

export function NoteEditor({
  initial,
  label,
  placeholder,
  editable,
  onChange,
  onReady,
  className,
  toolbar = true,
}: {
  initial: DocJson;
  label: string;
  placeholder: string;
  editable: boolean;
  onChange: (doc: DocJson) => void;
  onReady?: (editor: Editor | null) => void;
  className?: string;
  toolbar?: boolean;
}) {
  const change = useRef(onChange);
  useEffect(() => {
    change.current = onChange;
  }, [onChange]);
  const editor = useEditor({
    extensions: [
      ...noteExtensions(),
      Placeholder.configure({ placeholder, showOnlyWhenEditable: true }),
    ],
    content: asEditorContent(initial),
    editable,
    immediatelyRender: false,
    editorProps: {
      attributes: {
        class: cn("note-prose focus:outline-none", className),
        "aria-label": label,
        role: "textbox",
        "aria-multiline": "true",
        spellcheck: "true",
      },
    },
    onUpdate: ({ editor: current }) => {
      change.current(current.getJSON() as DocJson);
    },
  });
  useEffect(() => {
    // Without `false` this counts as an edit, and opening a note would save it.
    editor?.setEditable(editable, false);
  }, [editor, editable]);
  useEffect(() => {
    onReady?.(editor);
    return () => onReady?.(null);
  }, [editor, onReady]);

  return (
    <div className="flex flex-col rounded-[var(--radius-control)] border border-rule bg-paper">
      {toolbar && editable && editor ? (
        <div
          role="toolbar"
          aria-label={`${label} formatting`}
          className="flex gap-0.5 border-b border-rule px-1 py-0.5"
        >
          <IconButton
            label="Bold"
            tooltip={false}
            icon={<Bold size={14} aria-hidden />}
            onClick={() => editor.chain().focus().toggleBold().run()}
          />
          <IconButton
            label="Italic"
            tooltip={false}
            icon={<Italic size={14} aria-hidden />}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          />
          <IconButton
            label="Heading"
            tooltip={false}
            icon={<Heading2 size={14} aria-hidden />}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          />
          <IconButton
            label="Bulleted list"
            tooltip={false}
            icon={<List size={14} aria-hidden />}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          />
          <IconButton
            label="Numbered list"
            tooltip={false}
            icon={<ListOrdered size={14} aria-hidden />}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          />
          <IconButton
            label="Quote"
            tooltip={false}
            icon={<Quote size={14} aria-hidden />}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          />
        </div>
      ) : null}
      <EditorContent editor={editor} className="min-h-24 px-3 py-2" />
    </div>
  );
}
