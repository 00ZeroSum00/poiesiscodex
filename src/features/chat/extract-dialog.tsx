"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  ApiClientError,
  apiFetch,
  errorMessage,
  newIdempotencyKey,
} from "@/features/api/client.ts";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { CODEX_TYPE_LABEL, CODEX_TYPES, type CodexType } from "@/shared/schemas/codex.ts";
import type {
  ExtractCommitDto,
  ExtractItemDto,
  ExtractPreviewDto,
  ExtractSource,
} from "@/shared/schemas/extract.ts";
import { parseOutline } from "@/shared/text/outline-parser.ts";

// Extraction without AI (EXT-001, EXT-003, EXT-004, ADR-100): the text is parsed by fixed
// rules, every item is shown for the author to choose and correct, and only the chosen items
// are added, all together, after what is already there. Nothing is replaced.

interface Row {
  chosen: boolean;
  name: string;
  type: CodexType | "";
  aliases: string;
  description: string;
  item: ExtractItemDto;
}

function rowOf(item: ExtractItemDto): Row {
  return {
    chosen: item.problems.length === 0 && item.duplicateOf === null && item.existing === null,
    name: item.name,
    type: item.type ?? "",
    aliases: item.aliases.join(", "),
    description: item.description,
    item,
  };
}

function issuesOf(error: unknown): Map<number, string> {
  const map = new Map<number, string>();
  if (!(error instanceof ApiClientError)) return map;
  const issues = (error.details as { issues?: { path?: string; message?: string }[] } | null)
    ?.issues;
  for (const issue of issues ?? []) {
    const index = /^items\.(\d+)/.exec(issue.path ?? "")?.[1];
    if (index !== undefined) map.set(Number(index), issue.message ?? "Check this item.");
  }
  return map;
}

export function ExtractDialog({
  novelId,
  source,
  text,
  onClose,
}: {
  novelId: string;
  source: ExtractSource | null;
  /** Text to read instead of the source's own (required for pasted text). */
  text?: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const codex = useCodex();
  const [kind, setKind] = useState<"entries" | "outline">("entries");
  const [staged, setStaged] = useState<ExtractPreviewDto | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [outlineText, setOutlineText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [itemIssues, setItemIssues] = useState<Map<number, string>>(new Map());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!source) return;
    let live = true;
    void apiFetch<ExtractPreviewDto>(`/novels/${novelId}/extract/preview`, {
      method: "POST",
      body: { kind, source, ...(text === undefined ? {} : { text }) },
    })
      .then((result) => {
        if (!live) return;
        setStaged(result);
        setRows(result.items.map(rowOf));
        setOutlineText(result.text);
        setProblem(null);
        setItemIssues(new Map());
      })
      .catch((caught: unknown) => {
        if (live) setProblem(errorMessage(caught, "The text could not be read."));
      });
    return () => {
      live = false;
    };
  }, [novelId, source, kind, text]);

  const outline = useMemo(
    () => (kind === "outline" && outlineText.trim() ? parseOutline(outlineText) : null),
    [kind, outlineText],
  );
  const chosen = rows.filter((r) => r.chosen);
  const chosenInvalid = chosen.some((r) => !r.name.trim() || r.type === "");

  const update = (index: number, patch: Partial<Row>) => {
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  const commitEntries = async () => {
    if (!source) return;
    setBusy(true);
    setProblem(null);
    setItemIssues(new Map());
    const indexes = rows.map((row, i) => (row.chosen ? i : -1)).filter((i) => i >= 0);
    try {
      const result = await apiFetch<ExtractCommitDto>(`/novels/${novelId}/extract/commit`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: {
          kind: "entries",
          source,
          items: chosen.map((row) => ({
            name: row.name.trim(),
            type: row.type,
            aliases: row.aliases
              .split(",")
              .map((a) => a.trim())
              .filter(Boolean),
            description: row.description,
          })),
        },
      });
      codex.changed();
      toast.show({
        title: `${String(result.created)} ${result.created === 1 ? "entry" : "entries"} added to the Codex`,
        tone: "ok",
      });
      onClose();
    } catch (caught) {
      // Issues name positions in the chosen list; map them back to rows.
      const byChosen = issuesOf(caught);
      const byRow = new Map<number, string>();
      byChosen.forEach((message, i) => {
        const row = indexes[i];
        if (row !== undefined) byRow.set(row, message);
      });
      setItemIssues(byRow);
      setProblem(errorMessage(caught, "Nothing was added."));
    } finally {
      setBusy(false);
    }
  };

  const commitOutline = async () => {
    if (!source || !outline?.body) return;
    setBusy(true);
    setProblem(null);
    try {
      await apiFetch<ExtractCommitDto>(`/novels/${novelId}/extract/commit`, {
        method: "POST",
        headers: { "Idempotency-Key": newIdempotencyKey() },
        body: { kind: "outline", source, text: outlineText },
      });
      toast.show({
        title: "Outline added",
        description: `${String(outline.counts.acts)} acts, ${String(outline.counts.chapters)} chapters and ${String(outline.counts.scenes)} scenes, after the current outline.`,
        tone: "ok",
      });
      onClose();
    } catch (caught) {
      setProblem(errorMessage(caught, "Nothing was added."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={source !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Extract from text"
      description="Read with fixed rules (no AI). Nothing is added until you choose; existing entries and outline are never changed."
      wide
    >
      <div className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto">
        <fieldset className="flex flex-wrap gap-4">
          <legend className="sr-only">What to extract</legend>
          {(["entries", "outline"] as const).map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="extract-kind"
                checked={kind === value}
                onChange={() => {
                  setStaged(null);
                  setKind(value);
                }}
              />
              {value === "entries" ? "Codex entries" : "Outline (acts, chapters, scenes)"}
            </label>
          ))}
        </fieldset>
        {staged && <p className="text-xs text-ink-muted">From: {staged.sourceLabel}</p>}
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}

        {!staged ? (
          problem ? null : (
            <p className="text-ink-muted">Reading…</p>
          )
        ) : kind === "entries" ? (
          rows.length === 0 ? (
            <p className="text-ink-muted">
              No entries found. Lines like “Name (type): description” or a heading per entry are
              understood.
            </p>
          ) : (
            <ul aria-label="Entries found" className="flex flex-col gap-2">
              {rows.map((row, index) => {
                const { item } = row;
                const blocked = item.existing !== null;
                const label = row.name || `Item ${String(index + 1)}`;
                return (
                  <li
                    key={index}
                    className="flex flex-col gap-2 rounded border border-rule p-2"
                    aria-label={label}
                  >
                    <label className="flex items-center gap-2 font-medium">
                      <input
                        type="checkbox"
                        checked={row.chosen}
                        disabled={blocked}
                        onChange={(e) => {
                          update(index, { chosen: e.target.checked });
                        }}
                      />
                      Add “{label}”
                    </label>
                    {item.existing && (
                      <p className="text-xs text-ink-muted">
                        Already in the Codex as “{item.existing.name}” (
                        {CODEX_TYPE_LABEL[item.existing.type]}). Not added.
                      </p>
                    )}
                    {item.duplicateOf !== null && (
                      <p className="text-xs text-ink-muted">
                        Same name as item {item.duplicateOf + 1} in this text.
                      </p>
                    )}
                    {itemIssues.get(index) && (
                      <p role="alert" className="text-xs text-danger">
                        {itemIssues.get(index)}
                      </p>
                    )}
                    {row.chosen && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <TextField
                          label="Name"
                          maxLength={200}
                          value={row.name}
                          error={row.name.trim() ? undefined : "Give it a name."}
                          onChange={(e) => {
                            update(index, { name: e.target.value });
                          }}
                        />
                        <SelectField
                          label="Type"
                          value={row.type}
                          error={
                            row.type === ""
                              ? (item.problems.find((p) => p.startsWith("Choose a type")) ??
                                "Choose a type.")
                              : undefined
                          }
                          onChange={(e) => {
                            update(index, {
                              type: CODEX_TYPES.find((t) => t === e.target.value) ?? "",
                            });
                          }}
                          options={[
                            { value: "", label: "Choose…" },
                            ...CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_LABEL[t] })),
                          ]}
                        />
                        <TextField
                          label="Other names (comma-separated)"
                          value={row.aliases}
                          onChange={(e) => {
                            update(index, { aliases: e.target.value });
                          }}
                        />
                        <TextAreaField
                          label="Description"
                          rows={2}
                          maxLength={5000}
                          value={row.description}
                          onChange={(e) => {
                            update(index, { description: e.target.value });
                          }}
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        ) : (
          <>
            <TextAreaField
              label="Outline text (you can edit it first)"
              rows={8}
              value={outlineText}
              onChange={(e) => {
                setOutlineText(e.target.value);
              }}
              hint="# act, ## chapter, ### or list item = scene; plain lines below an item become its summary."
            />
            {outline?.body ? (
              <p role="status">
                Will add {outline.counts.acts} acts, {outline.counts.chapters} chapters and{" "}
                {outline.counts.scenes} scenes after the current outline.
              </p>
            ) : (
              <p role="alert" className="text-danger">
                {outline?.error ?? "Nothing to add."}
              </p>
            )}
            {outline?.warnings.map((w) => (
              <p key={w} className="text-xs text-ink-muted">
                {w}
              </p>
            ))}
          </>
        )}
      </div>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        {kind === "entries" ? (
          <Button
            variant="primary"
            busy={busy}
            disabled={chosen.length === 0 || chosenInvalid}
            onClick={() => void commitEntries()}
          >
            {chosen.length === 1 ? "Add 1 entry" : `Add ${String(chosen.length)} entries`}
          </Button>
        ) : (
          <Button
            variant="primary"
            busy={busy}
            disabled={!outline?.body}
            onClick={() => void commitOutline()}
          >
            Add to outline
          </Button>
        )}
      </div>
    </Dialog>
  );
}
