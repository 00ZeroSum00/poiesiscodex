"use client";

import { EditorContent, useEditor } from "@tiptap/react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/components/ui/cn.ts";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { DiffList } from "@/features/write/compare-dialog.tsx";
import { downloadText, sceneFileName } from "@/features/write/download.ts";
import { manuscriptExtensions } from "@/shared/editor/extensions.ts";
import { asEditorContent, EMPTY_DOC, type DocJson } from "@/shared/editor/schema.ts";
import {
  REVISION_REASON_LABEL,
  type ContentDto,
  type RevisionDetailDto,
  type RevisionDto,
} from "@/shared/schemas/manuscript.ts";

// Revision history of one scene (RVN-001…003, RVN-005): newest first, a read-only preview,
// and restore — which first keeps the current text as a revision, so it can be undone.

const when = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function Preview({ doc }: { doc: DocJson }) {
  const editor = useEditor({
    extensions: manuscriptExtensions(),
    content: asEditorContent(doc),
    editable: false,
    immediatelyRender: false,
    editorProps: {
      attributes: { class: "manuscript-prose manuscript-preview", "aria-label": "Revision text" },
    },
  });
  useEffect(() => {
    editor?.commands.setContent(asEditorContent(doc), { emitUpdate: false });
  }, [editor, doc]);
  return <EditorContent editor={editor} />;
}

export function RevisionHistory({
  open,
  onOpenChange,
  sceneId,
  sceneLabel,
  editable,
  prepare,
  clientId,
  currentDoc,
  onRestored,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sceneId: string;
  sceneLabel: string;
  editable: boolean;
  /** Saves pending text; resolves to the current version, or null if it couldn't. */
  prepare: () => Promise<number | null>;
  clientId: string;
  currentDoc: () => DocJson | null;
  onRestored: (content: ContentDto) => Promise<void>;
}) {
  const [list, setList] = useState<RevisionDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<RevisionDetailDto | null>(null);
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [comparing, setComparing] = useState<DocJson | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    void prepare()
      .then(() => apiFetch<RevisionDto[]>(`/scenes/${sceneId}/revisions?limit=100`))
      .then((rows) => {
        if (!live) return;
        setList(rows);
        setError(null);
      })
      .catch((err: unknown) => {
        if (live) setError(errorMessage(err, "Couldn't load the history."));
      });
    return () => {
      live = false;
      setSelected(null);
      setList(null);
    };
    // Reload each time the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sceneId]);

  const choose = async (revision: RevisionDto) => {
    setComparing(null);
    setLoadingId(revision.id);
    try {
      setSelected(await apiFetch<RevisionDetailDto>(`/revisions/${revision.id}`));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingId(null);
    }
  };

  const restore = async () => {
    if (!selected) return;
    const version = await prepare();
    if (version === null) {
      setError("This scene has unsaved changes that couldn't be saved. Resolve that first.");
      return;
    }
    try {
      const content = await apiFetch<ContentDto>(`/revisions/${selected.id}/restore`, {
        method: "POST",
        body: { expectedVersion: version, clientId },
      });
      await onRestored(content);
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err, "Couldn't restore this revision."));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={`History of “${sceneLabel}”`} wide>
      {error ? (
        <p role="alert" className="mb-3 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {list === null ? (
        <p className="text-sm text-ink-muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-ink-muted">
          No revisions yet. A copy is kept automatically every 10 minutes while you write, before
          restoring or splitting, and whenever you save a checkpoint.
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-[14rem_1fr]">
          <ul
            className="max-h-[50dvh] overflow-y-auto rounded border border-rule"
            aria-label="Revisions"
          >
            {list.map((revision) => (
              <li key={revision.id}>
                <button
                  type="button"
                  aria-current={selected?.id === revision.id ? "true" : undefined}
                  onClick={() => void choose(revision)}
                  className={cn(
                    "flex w-full flex-col items-start border-b border-rule px-3 py-2 text-left text-sm hover:bg-sunken",
                    selected?.id === revision.id && "bg-accent-wash",
                  )}
                >
                  <span className="font-medium">
                    {revision.label || REVISION_REASON_LABEL[revision.reason]}
                  </span>
                  <span className="text-xs text-ink-muted">
                    {when.format(new Date(revision.createdAt))} ·{" "}
                    {revision.wordCount.toLocaleString()} words
                    {loadingId === revision.id ? " · loading…" : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="min-h-40 rounded border border-rule p-3">
            {selected ? (
              <>
                <div className="max-h-[42dvh] overflow-y-auto">
                  {selected.readable && comparing ? (
                    <DiffList
                      before={selected.doc}
                      after={comparing}
                      beforeLabel="this revision"
                      afterLabel="the current text"
                    />
                  ) : selected.readable ? (
                    <Preview doc={selected.doc ?? EMPTY_DOC} />
                  ) : (
                    <p className="text-sm text-ink-muted">
                      This copy can&apos;t be shown by this version of PoiesisCodex. You can still
                      download it.
                    </p>
                  )}
                </div>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  {!selected.readable ? (
                    <Button
                      onClick={() => {
                        downloadText(
                          sceneFileName(sceneLabel, "json"),
                          JSON.stringify(selected.raw, null, 2),
                          "application/json",
                        );
                      }}
                    >
                      Download
                    </Button>
                  ) : null}
                  {selected.readable ? (
                    <Button
                      aria-pressed={comparing !== null}
                      onClick={() => {
                        setComparing(comparing ? null : (currentDoc() ?? EMPTY_DOC));
                      }}
                    >
                      Compare with current
                    </Button>
                  ) : null}
                  {editable && selected.readable ? (
                    <ConfirmDialog
                      trigger={(openConfirm) => (
                        <Button variant="primary" onClick={openConfirm}>
                          Restore this version
                        </Button>
                      )}
                      title="Restore this version?"
                      description="The scene's current text is kept in its history first, so you can come back to it."
                      confirmLabel="Restore"
                      onConfirm={restore}
                    />
                  ) : null}
                </div>
              </>
            ) : (
              <p className="text-sm text-ink-muted">Choose a revision to see its text.</p>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
