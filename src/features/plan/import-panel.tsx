"use client";

import { FileUp } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, newIdempotencyKey } from "@/features/api/client.ts";
import { usePlan } from "@/features/plan/plan-shared.tsx";
import { actName } from "@/features/plan/structure-ops.ts";
import { UNSUPPORTED_LABEL, type ImportFormat } from "@/shared/import/blocks.ts";
import {
  LEVEL_ROLES,
  LEVEL_ROLE_LABEL,
  applyMapping,
  headingLevels,
  type ImportMapping,
  type LevelRole,
} from "@/shared/import/mapping.ts";
import {
  IMPORT_ACCEPT,
  IMPORT_MAX_BYTES,
  type ImportPreviewDto,
  type ImportResultDto,
} from "@/shared/schemas/import.ts";

// Import a manuscript file (IO-005…007, ADR-107…109): choose a file, see what is kept and
// what is not, decide what headings and breaks mean, check the result, then import. Nothing
// is saved before Import; everything is added after what exists.

const FORMAT_LABEL: Record<ImportFormat, string> = {
  docx: "Word document",
  html: "Web page (HTML)",
  markdown: "Markdown",
  text: "Plain text",
};

const SHOWN_SCENES = 300;

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

function sizeText(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function ImportPanel({ onClose }: { onClose: () => void }) {
  const { store, structure, numbers } = usePlan();
  const toast = useToast();
  const fileId = useId();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreviewDto | null>(null);
  const [mapping, setMapping] = useState<ImportMapping | null>(null);
  const [targetKind, setTargetKind] = useState<"new_act" | "act">("new_act");
  const [actTitle, setActTitle] = useState("");
  const [actId, setActId] = useState(structure.acts[structure.acts.length - 1]?.id ?? "");
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState(newIdempotencyKey);

  const levels = useMemo(() => (preview ? headingLevels(preview.blocks) : []), [preview]);
  const mapped = useMemo(
    () => (preview && mapping ? applyMapping(preview.blocks, mapping) : null),
    [preview, mapping],
  );
  const usesActs = mapping ? Object.values(mapping.levels).includes("act") : false;

  const choose = async (file: File | undefined) => {
    setError(null);
    setPreview(null);
    setMapping(null);
    if (!file) return;
    if (file.size > IMPORT_MAX_BYTES) {
      setError("Files up to 20 MB can be imported.");
      return;
    }
    setReading(true);
    try {
      const form = new FormData();
      form.set("file", file);
      const result = await apiFetch<ImportPreviewDto>(
        `/novels/${structure.novelId}/import/preview`,
        {
          method: "POST",
          body: form,
        },
      );
      setPreview(result);
      setMapping(result.suggested);
      setActTitle(result.fileName.replace(/\.[^.]+$/, ""));
      setKey(newIdempotencyKey());
    } catch (caught) {
      setError(message(caught));
    } finally {
      setReading(false);
    }
  };

  const submit = async () => {
    if (!preview || !mapping || !mapped || mapped.errors.length > 0) return;
    setSaving(true);
    setError(null);
    try {
      const result = await apiFetch<ImportResultDto>(`/novels/${structure.novelId}/import/commit`, {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: {
          importId: preview.importId,
          mapping,
          target:
            usesActs || targetKind === "new_act"
              ? { kind: "new_act", title: actTitle.trim() }
              : { kind: "act", actId },
        },
      });
      await store.reload();
      toast.show({
        title: "Imported",
        description: `${plural(result.record.counts.scenes, "scene", "scenes")} in ${plural(result.record.counts.chapters, "chapter", "chapters")} added after your outline.`,
      });
      onClose();
    } catch (caught) {
      setError(message(caught));
    } finally {
      setSaving(false);
    }
  };

  const setLevel = (level: number, role: LevelRole) => {
    if (mapping) setMapping({ ...mapping, levels: { ...mapping.levels, [String(level)]: role } });
  };
  const setBreak = (patch: Partial<ImportMapping["breaks"]>) => {
    if (mapping) setMapping({ ...mapping, breaks: { ...mapping.breaks, ...patch } });
  };

  let shown = 0;

  return (
    <div className="flex max-h-[75vh] flex-col gap-4 overflow-y-auto pr-1">
      <p className="text-ink-muted">
        Import a Word document (.docx), web page (.html), Markdown (.md) or plain text (.txt), up to
        20 MB. You will see what is kept and decide how headings become acts, chapters and scenes
        before anything is added. Everything goes after your current outline; nothing is replaced.
        The original file is kept in the novel’s import history.
      </p>
      <div className="flex flex-col gap-1">
        <label htmlFor={fileId} className="font-medium">
          File to import
        </label>
        <input
          id={fileId}
          type="file"
          accept={IMPORT_ACCEPT}
          disabled={reading || saving}
          onChange={(event) => {
            void choose(event.target.files?.[0]);
          }}
          className="text-control file:mr-3 file:h-8 file:rounded-[var(--radius-control)] file:border file:border-rule file:bg-paper file:px-3 file:text-ink"
        />
      </div>
      {reading ? (
        <p aria-live="polite" className="text-ink-muted">
          Reading the file…
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}

      {preview && mapping && mapped ? (
        <>
          <p className="font-medium" data-testid="import-file">
            {preview.fileName} · {FORMAT_LABEL[preview.format]} · {sizeText(preview.bytes)}
          </p>

          <section aria-labelledby={`${fileId}-kept`} className="flex flex-col gap-1">
            <h3 id={`${fileId}-kept`} className="font-semibold">
              What is imported
            </h3>
            <p className="text-control text-ink-muted">
              Text, headings, bold, italic, underline, strikethrough, web and email links, lists,
              quotes and line breaks.
            </p>
            {preview.report.unsupported.length > 0 ? (
              <>
                <h4 className="mt-1 text-control font-semibold">Not imported as it is</h4>
                <ul aria-label="Not imported as it is" className="list-disc pl-5 text-control">
                  {preview.report.unsupported.map((item) => (
                    <li key={item.kind}>
                      {UNSUPPORTED_LABEL[item.kind]}: {item.count.toLocaleString()}
                      {item.examples.length > 0 ? (
                        <span className="text-ink-muted"> — e.g. {item.examples.join("; ")}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-control">Everything in this file can be imported.</p>
            )}
            {preview.report.notes.map((note) => (
              <p key={note} className="text-control text-ink-muted">
                {note}
              </p>
            ))}
          </section>

          <fieldset className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3">
            <legend className="px-1 font-semibold">Headings</legend>
            {levels.length === 0 ? (
              <p className="text-control text-ink-muted">
                No headings were found: the text becomes one chapter, split into scenes at scene
                breaks.
              </p>
            ) : (
              levels.map((level) => (
                <SelectField
                  key={level.level}
                  label={`${level.level === 0 ? "Title" : `Level ${String(level.level)} headings`} (${plural(level.count, "heading", "headings")}, first “${level.first.slice(0, 40)}”)`}
                  value={mapping.levels[String(level.level)] ?? "text"}
                  onChange={(event) => {
                    setLevel(level.level, event.target.value as LevelRole);
                  }}
                  options={LEVEL_ROLES.map((role) => ({
                    value: role,
                    label: LEVEL_ROLE_LABEL[role],
                  }))}
                />
              ))
            )}
          </fieldset>

          <fieldset className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3">
            <legend className="px-1 font-semibold">Scene breaks</legend>
            <p className="text-control text-ink-muted">A new scene starts at:</p>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={mapping.breaks.markers}
                onChange={(event) => {
                  setBreak({ markers: event.target.checked });
                }}
              />
              Lines of ornaments such as * * *, *** or #
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={mapping.breaks.rules}
                onChange={(event) => {
                  setBreak({ rules: event.target.checked });
                }}
              />
              Horizontal lines
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={mapping.breaks.pageBreaks}
                onChange={(event) => {
                  setBreak({ pageBreaks: event.target.checked });
                }}
              />
              Page breaks
            </label>
            <TextField
              label="Also at a line with exactly this text (optional)"
              value={mapping.breaks.custom}
              maxLength={40}
              onChange={(event) => {
                setBreak({ custom: event.target.value });
              }}
            />
          </fieldset>

          {usesActs ? null : (
            <fieldset className="flex flex-col gap-2 rounded-[var(--radius-panel)] border border-rule p-3">
              <legend className="px-1 font-semibold">Where the chapters go</legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`${fileId}-target`}
                  checked={targetKind === "new_act"}
                  onChange={() => {
                    setTargetKind("new_act");
                  }}
                />
                In a new act at the end
              </label>
              {targetKind === "new_act" ? (
                <TextField
                  label="Title of the new act"
                  value={actTitle}
                  maxLength={200}
                  onChange={(event) => {
                    setActTitle(event.target.value);
                  }}
                />
              ) : null}
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name={`${fileId}-target`}
                  checked={targetKind === "act"}
                  disabled={structure.acts.length === 0}
                  onChange={() => {
                    setTargetKind("act");
                  }}
                />
                After the last chapter of an existing act
              </label>
              {targetKind === "act" && structure.acts.length > 0 ? (
                <SelectField
                  label="Act"
                  value={actId}
                  onChange={(event) => {
                    setActId(event.target.value);
                  }}
                  options={structure.acts.map((act) => ({
                    value: act.id,
                    label: actName(act, numbers.acts),
                  }))}
                />
              ) : null}
            </fieldset>
          )}

          <section
            aria-labelledby={`${fileId}-result`}
            aria-live="polite"
            className="flex flex-col gap-2"
          >
            <h3 id={`${fileId}-result`} className="font-semibold">
              Result
            </h3>
            <p className="font-medium" data-testid="import-counts">
              Will add {usesActs ? `${plural(mapped.counts.acts, "act", "acts")}, ` : ""}
              {plural(mapped.counts.chapters, "chapter", "chapters")} and{" "}
              {plural(mapped.counts.scenes, "scene", "scenes")} (
              {plural(mapped.counts.words, "word", "words")}).
            </p>
            {mapped.errors.map((text) => (
              <p key={text} role="alert" className="text-danger">
                {text}
              </p>
            ))}
            {mapped.warnings.map((text) => (
              <p key={text} className="text-control text-warn">
                {text}
              </p>
            ))}
            <ol
              aria-label="Acts, chapters and scenes to add"
              className="max-h-72 overflow-y-auto rounded-[var(--radius-control)] border border-rule p-2 text-control"
            >
              {mapped.acts.map((act, a) => (
                <li key={`a${String(a)}`}>
                  {usesActs ? (
                    <span className="font-semibold">{act.title || "Act (untitled)"}</span>
                  ) : null}
                  <ol className={usesActs ? "ml-4" : ""}>
                    {act.chapters.map((chapter, c) => (
                      <li key={`c${String(c)}`}>
                        <span className="font-medium">{chapter.title || "Chapter (untitled)"}</span>
                        <ul className="ml-4 list-disc pl-3">
                          {chapter.scenes.map((scene, s) => {
                            shown++;
                            if (shown > SHOWN_SCENES) return null;
                            return (
                              <li key={`s${String(s)}`}>
                                {scene.title || (
                                  <span className="italic text-ink-muted">Untitled scene</span>
                                )}{" "}
                                <span className="text-ink-muted">
                                  · {plural(scene.words, "word", "words")}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ol>
            {mapped.counts.scenes > SHOWN_SCENES ? (
              <p className="text-xs text-ink-muted">
                Showing the first {String(SHOWN_SCENES)} scenes.
              </p>
            ) : null}
          </section>

          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              icon={<FileUp size={16} aria-hidden />}
              busy={saving}
              disabled={mapped.errors.length > 0 || (targetKind === "act" && !usesActs && !actId)}
              onClick={() => {
                void submit();
              }}
            >
              Import
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
