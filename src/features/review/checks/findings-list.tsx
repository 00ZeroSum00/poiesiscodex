"use client";

import { TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import type { Outline } from "@/shared/review/analyze.ts";
import { CERTAINTY_WORDS, STATUS_WORDS, findable, possible } from "@/shared/review/check-words.ts";
import {
  FINDING_STATUSES,
  type FindingStatus,
  type StoryFindingDto,
} from "@/shared/schemas/story-checks.ts";

// The author's list of possible contradictions (REV-008, ADR-149): both passages in the author's
// own words, a way to each, and the author's decision. Deciding never changes the story.

type Show = "todo" | FindingStatus | "all";

const SHOW: { value: Show; label: string }[] = [
  { value: "todo", label: "Not decided and to fix" },
  ...FINDING_STATUSES.map((value) => ({ value, label: STATUS_WORDS[value] })),
  { value: "all", label: "All" },
];

const matches = (finding: StoryFindingDto, show: Show) =>
  show === "all" ||
  (show === "todo"
    ? finding.status === "open" || finding.status === "to_fix"
    : finding.status === show);

const ACTION: Record<FindingStatus, string> = {
  open: "Decide later",
  to_fix: "To fix",
  dismissed: "Dismiss",
  resolved: "Mark resolved",
};

const short = (text: string) => (text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text);

const passageHref = (novelId: string, sceneId: string, quote: string) =>
  `/novels/${novelId}/write?scene=${sceneId}&find=${encodeURIComponent(findable(quote))}`;

export function FindingsList({
  novelId,
  outline,
  findings,
  onChanged,
  reload,
}: {
  novelId: string;
  outline: Outline;
  findings: StoryFindingDto[];
  onChanged: (finding: StoryFindingDto) => void;
  reload: () => Promise<void>;
}) {
  const [show, setShow] = useState<Show>("todo");
  const [chapter, setChapter] = useState("");
  const [certainty, setCertainty] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [last, setLast] = useState<{ finding: StoryFindingDto; before: FindingStatus } | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);

  // Once the list shows the decision, so the element is the one that stays.
  const [focusOn, setFocusOn] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (focusOn) document.getElementById(focusOn.id)?.focus();
  }, [focusOn]);

  const chapterOf = useMemo(
    () => new Map(outline.scenes.map((scene) => [scene.id, scene.chapterId])),
    [outline],
  );
  const inPlace = findings.filter(
    (f) =>
      (!chapter || chapterOf.get(f.sceneId) === chapter) &&
      (!certainty || f.certainty === certainty),
  );
  const visible = inPlace.filter((f) => matches(f, show));
  const groups: { sceneId: string; label: string; list: StoryFindingDto[] }[] = [];
  for (const finding of visible) {
    const group = groups.at(-1);
    if (group?.sceneId === finding.sceneId) group.list.push(finding);
    else groups.push({ sceneId: finding.sceneId, label: finding.sceneLabel, list: [finding] });
  }
  const withFindings = new Set(findings.map((f) => chapterOf.get(f.sceneId)));

  const mark = async (finding: StoryFindingDto, status: FindingStatus) => {
    // Where the keyboard goes when the decision takes this one out of the list.
    const at = visible.findIndex((f) => f.id === finding.id);
    const neighbour = visible[at + 1] ?? visible[at - 1];
    setBusy(finding.id);
    setProblem(null);
    try {
      const next = await apiFetch<StoryFindingDto>(
        `/novels/${novelId}/story-findings/${finding.id}`,
        { method: "PATCH", body: { expectedVersion: finding.version, status } },
      );
      onChanged(next);
      setLast({ finding: next, before: finding.status });
      const card = matches(next, show) ? next.id : neighbour?.id;
      setFocusOn({ id: card ? `finding-${card}` : "findings" });
    } catch (caught) {
      setProblem(
        caught instanceof ApiClientError && caught.status === 409
          ? "This one was changed in another window. The list now shows it as it is; decide again."
          : errorMessage(caught, "Your decision could not be saved."),
      );
      await reload();
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby="findings" className="flex flex-col gap-3">
      <div>
        <h2 id="findings" tabIndex={-1} className="text-heading font-semibold outline-none">
          Possible contradictions
        </h2>
        <p className="max-w-prose text-control text-ink-muted">
          A model’s opinion, not a fact. The quotes are your own words, found in your text. Deciding
          here never changes the story.
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          label="Show"
          value={show}
          onChange={(event) => {
            setShow(event.target.value as Show);
          }}
          options={SHOW.map(({ value, label }) => ({
            value,
            label: `${label} (${String(inPlace.filter((f) => matches(f, value)).length)})`,
          }))}
        />
        <SelectField
          label="Chapter"
          className="max-w-[min(20rem,calc(100vw-3rem))]"
          value={chapter}
          onChange={(event) => {
            setChapter(event.target.value);
          }}
          options={[
            { value: "", label: "All chapters" },
            ...outline.chapters
              .filter((c) => withFindings.has(c.id))
              .map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
        <SelectField
          label="The model was"
          value={certainty}
          onChange={(event) => {
            setCertainty(event.target.value);
          }}
          options={[
            { value: "", label: "Sure or not" },
            { value: "certain", label: "Certain" },
            { value: "likely", label: "Fairly sure" },
            { value: "unsure", label: "Unsure" },
          ]}
        />
      </div>
      <div role="status" className="flex min-h-8 flex-wrap items-center gap-2 text-control">
        <span className="text-ink-muted">
          {visible.length === findings.length
            ? possible(findings.length)
            : `${visible.length.toLocaleString()} of ${possible(findings.length)}`}
        </span>
        {last ? (
          <>
            <span>
              {STATUS_WORDS[last.finding.status]}: “{short(last.finding.sceneQuote)}”
            </span>
            <Button
              variant="ghost"
              disabled={busy !== null}
              onClick={() => {
                const { finding, before } = last;
                void mark(finding, before).then(() => {
                  setLast(null);
                });
              }}
            >
              Undo
            </Button>
          </>
        ) : null}
      </div>
      {problem ? (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      ) : null}
      {visible.length === 0 ? (
        <p className="text-ink-muted">Nothing in your list matches this.</p>
      ) : (
        groups.map((group) => (
          <section
            key={group.sceneId}
            aria-label={group.label}
            className="flex flex-col gap-1 border-t border-rule pt-3"
          >
            <h3 className="text-base font-semibold">{group.label}</h3>
            <ul className="divide-y divide-rule">
              {group.list.map((finding) => (
                <Finding
                  key={finding.id}
                  novelId={novelId}
                  finding={finding}
                  busy={busy !== null}
                  onMark={(status) => {
                    void mark(finding, status);
                  }}
                />
              ))}
            </ul>
          </section>
        ))
      )}
    </section>
  );
}

function Finding({
  novelId,
  finding,
  busy,
  onMark,
}: {
  novelId: string;
  finding: StoryFindingDto;
  busy: boolean;
  onMark: (status: FindingStatus) => void;
}) {
  const codex = useOptionalCodex();
  const { source } = finding;
  const link = "text-control text-accent underline-offset-2 hover:underline";
  return (
    <li
      id={`finding-${finding.id}`}
      tabIndex={-1}
      aria-label={`Possible contradiction: ${short(finding.sceneQuote)}`}
      className="flex flex-col gap-3 py-4 first:pt-1"
    >
      <div className="grid gap-x-8 gap-y-3 md:grid-cols-2">
        <Passage where="In this scene" quote={finding.sceneQuote}>
          <Link className={link} href={passageHref(novelId, finding.sceneId, finding.sceneQuote)}>
            Show in the scene
          </Link>
        </Passage>
        <Passage
          where={
            source.kind === "entry"
              ? `In the Codex: ${source.label || "an entry no longer there"}`
              : `Earlier: ${source.label || "a scene no longer there"}`
          }
          quote={finding.sourceQuote}
        >
          {source.kind === "scene" ? (
            <Link className={link} href={passageHref(novelId, source.id, finding.sourceQuote)}>
              Show in the earlier scene
            </Link>
          ) : codex ? (
            <button
              type="button"
              className={link}
              onClick={() => {
                codex.openEntry(source.id);
              }}
            >
              Open {source.label || "the entry"}
            </button>
          ) : null}
        </Passage>
      </div>
      <p className="max-w-prose">
        {finding.explanation ? `${finding.explanation} ` : ""}
        <span className="text-ink-muted">{CERTAINTY_WORDS[finding.certainty]}.</span>
      </p>
      {finding.freshness === "current" ? null : (
        <p className="flex items-start gap-2 text-control text-warn">
          <TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0" />
          {finding.freshness === "changed"
            ? "The text has changed since this check, but both quotes are still there."
            : "The text has changed and a quote is no longer there. This may already be solved."}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-control font-medium">{STATUS_WORDS[finding.status]}</span>
        {FINDING_STATUSES.filter((status) => status !== finding.status).map((status) => (
          <Button
            key={status}
            disabled={busy}
            aria-label={`${ACTION[status]}: ${short(finding.sceneQuote)}`}
            onClick={() => {
              onMark(status);
            }}
          >
            {ACTION[status]}
          </Button>
        ))}
      </div>
    </li>
  );
}

function Passage({
  where,
  quote,
  children,
}: {
  where: string;
  quote: string;
  children: React.ReactNode;
}) {
  return (
    <figure className="flex min-w-0 flex-col items-start gap-1">
      <figcaption className="text-control break-words text-ink-muted">{where}</figcaption>
      <blockquote className="font-manuscript break-words whitespace-pre-line">“{quote}”</blockquote>
      {children}
    </figure>
  );
}
