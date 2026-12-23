"use client";

import { RefreshCw } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { apiFetch } from "@/features/api/client.ts";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import { ChecksView } from "@/features/review/checks/checks-view.tsx";
import {
  BarList,
  ChartSection,
  Stat,
  type Cell,
  type TableData,
} from "@/features/review/review-parts.tsx";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import {
  DEFAULT_REVIEW_OPTIONS,
  appearances,
  charactersPerScene,
  coverage,
  longAbsences,
  outlineOf,
  presenceMap,
  wordStats,
  type Outline,
  type ReviewOptions,
  type ReviewScene,
} from "@/shared/review/analyze.ts";
import { CODEX_TYPES, CODEX_TYPE_LABEL, type CodexType } from "@/shared/schemas/codex.ts";
import type { ReviewDto } from "@/shared/schemas/review.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";
import { readingStats } from "@/shared/text/word-count.ts";

// Review workspace (REV-001…007, ADR-102…105). One read when the page opens (and when the
// Codex changes or the author refreshes); everything else is computed in the browser from
// that read, so filters and thresholds never go back to the server.

/** Most rows a grid shows at once; the table and CSV always have all of them. */
const MAX_GRID_ROWS = 40;
/** While index work is pending, read again after this long. */
const PENDING_REFRESH_MS = 4000;

const VIEWS = ["words", "appearances", "characters", "subplots", "checks"] as const;

const STATUS_LABEL: Record<string, string> = {
  planned: "Planned",
  draft: "Draft",
  revised: "Revised",
  final: "Final",
};

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function ReviewWorkspace({ novelId, novelTitle }: { novelId: string; novelTitle: string }) {
  const codex = useOptionalCodex();
  const codexRevision = codex?.revision ?? 0;
  const { layout } = useLayout();
  // The tab is in the address, so Back returns to it after following a link to a scene.
  const view = useSearchParams().get("view");
  const [data, setData] = useState<ReviewDto | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [refreshes, setRefreshes] = useState(0);
  const [countDetected, setCountDetected] = useState(DEFAULT_REVIEW_OPTIONS.countDetected);
  const [crowdedAbove, setCrowdedAbove] = useState(DEFAULT_REVIEW_OPTIONS.crowdedAbove);
  const [absenceScenes, setAbsenceScenes] = useState(DEFAULT_REVIEW_OPTIONS.absenceScenes);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await apiFetch<ReviewDto>(`/novels/${novelId}/review`));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [novelId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the first read when the page opens or the Codex changes
    void load();
  }, [load, codexRevision]);

  const pending = data?.index.pending ?? 0;
  useEffect(() => {
    if (pending === 0) return;
    const timer = setTimeout(() => {
      void load();
    }, PENDING_REFRESH_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [pending, data, load]);

  const options: ReviewOptions = {
    wordsPerPage: layout.write.wordsPerPage,
    wordsPerMinute: layout.write.wordsPerMinute,
    countDetected,
    crowdedAbove,
    absenceScenes,
  };
  const outline = useMemo(() => (data ? outlineOf(data) : null), [data]);

  return (
    <section
      aria-label="Review workspace"
      className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-title font-semibold">Review</h1>
        <Button
          icon={<RefreshCw size={16} aria-hidden />}
          busy={loading}
          onClick={() => {
            setRefreshes((n) => n + 1);
            void load();
          }}
        >
          Refresh
        </Button>
      </div>

      {failed && !data ? (
        <p role="alert" className="text-danger">
          The review could not be loaded. Check that the app is running, then choose Refresh.
        </p>
      ) : null}
      {!data || !outline ? (
        failed ? null : (
          <p className="text-ink-muted" aria-busy>
            Loading the review…
          </p>
        )
      ) : outline.scenes.length === 0 ? (
        <EmptyReview novelId={novelId} />
      ) : (
        <>
          <IndexState data={data} />
          <WordSummary outline={outline} options={options} />
          <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-control">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={countDetected}
                onChange={(event) => {
                  setCountDetected(event.target.checked);
                }}
              />
              Count detected mentions as appearances
            </label>
            <span className="text-ink-muted">
              {countDetected
                ? "Appearances are POV, manual references and names found in the prose."
                : "Appearances are POV and manual references only."}
            </span>
          </div>
          <Tabs
            label="Review views"
            defaultValue={VIEWS.find((name) => name === view) ?? "words"}
            onChange={(next) => {
              window.history.replaceState(null, "", `?view=${next}`);
            }}
            tabs={[
              {
                value: "words",
                label: "Words",
                content: (
                  <WordsView
                    novelId={novelId}
                    outline={outline}
                    options={options}
                    novelTitle={novelTitle}
                  />
                ),
              },
              {
                value: "appearances",
                label: "Appearances",
                content: (
                  <AppearancesView
                    data={data}
                    outline={outline}
                    options={options}
                    novelTitle={novelTitle}
                  />
                ),
              },
              {
                value: "characters",
                label: "Characters per scene",
                content: (
                  <CharactersView
                    data={data}
                    outline={outline}
                    options={options}
                    novelTitle={novelTitle}
                    setCrowdedAbove={setCrowdedAbove}
                    setAbsenceScenes={setAbsenceScenes}
                  />
                ),
              },
              {
                value: "subplots",
                label: "Subplots and labels",
                content: (
                  <CoverageView
                    data={data}
                    outline={outline}
                    options={options}
                    novelTitle={novelTitle}
                  />
                ),
              },
              {
                value: "checks",
                label: "Checks",
                content: (
                  <ChecksView
                    novelId={novelId}
                    data={data}
                    outline={outline}
                    revision={codexRevision + refreshes}
                  />
                ),
              },
            ]}
          />
        </>
      )}
    </section>
  );
}

function EmptyReview({ novelId }: { novelId: string }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-[var(--radius-panel)] border border-dashed border-rule bg-surface px-6 py-10">
      <h2 className="text-heading font-semibold">Nothing to review yet</h2>
      <p className="max-w-prose text-ink-muted">
        This novel has no scenes. Once you add scenes and write, this page shows word counts, pages
        and reading time, where your characters appear, how many share each scene, and which
        subplots and labels run through the story.
      </p>
      <div className="flex flex-wrap gap-3">
        <Link className="underline underline-offset-2" href={`/novels/${novelId}/plan`}>
          Plan your scenes
        </Link>
        <Link className="underline underline-offset-2" href={`/novels/${novelId}/write`}>
          Start writing
        </Link>
      </div>
    </div>
  );
}

function IndexState({ data }: { data: ReviewDto }) {
  const { pending, failed, stale } = data.index;
  if (pending === 0 && failed === 0) {
    return (
      <p role="status" className="text-control text-ink-muted">
        Detected mentions are up to date.
      </p>
    );
  }
  return (
    <p
      role="status"
      className="rounded-[var(--radius-panel)] border border-warn bg-surface px-3 py-2 text-control"
    >
      {pending > 0
        ? `Detected mentions are still being counted for ${plural(pending, "scene", "scenes")}; those counts may change. `
        : ""}
      {stale > 0
        ? `${plural(stale, "scene has", "scenes have")} waited more than five minutes. `
        : ""}
      {failed > 0
        ? `${plural(failed, "scene", "scenes")} could not be indexed; their detected counts are missing until the scene is saved again. `
        : ""}
      Word counts, POV and manual references are always current. Scenes marked † are affected.
    </p>
  );
}

function WordSummary({ outline, options }: { outline: Outline; options: ReviewOptions }) {
  const stats = wordStats(outline, options);
  return (
    <dl
      aria-label="Manuscript totals"
      className="grid grid-cols-2 gap-x-8 gap-y-4 border-y border-rule py-4 sm:flex sm:flex-wrap"
    >
      <Stat label="Words" value={stats.words.toLocaleString()} />
      <Stat
        label="Pages"
        value={stats.pages.toLocaleString()}
        note={`${String(options.wordsPerPage)} words a page`}
      />
      <Stat
        label="Reading time"
        value={`${stats.minutes.toLocaleString()} min`}
        note={`${String(options.wordsPerMinute)} words a minute`}
      />
      <Stat label="Acts" value={stats.acts.toLocaleString()} />
      <Stat label="Chapters" value={stats.chapters.toLocaleString()} />
      <Stat
        label="Scenes"
        value={stats.scenes.toLocaleString()}
        note={stats.emptyScenes > 0 ? `${String(stats.emptyScenes)} not written yet` : undefined}
      />
      {stats.sceneWords ? (
        <Stat
          label="Words per scene"
          value={stats.sceneWords.median.toLocaleString()}
          note={`median · ${stats.sceneWords.min.toLocaleString()}–${stats.sceneWords.max.toLocaleString()}`}
        />
      ) : null}
    </dl>
  );
}

const writeHref = (novelId: string, sceneId: string) => `/novels/${novelId}/write?scene=${sceneId}`;

function WordsView({
  novelId,
  outline,
  options,
  novelTitle,
}: {
  novelId: string;
  outline: Outline;
  options: ReviewOptions;
  novelTitle: string;
}) {
  const [level, setLevel] = useState<"chapter" | "scene" | "act">("chapter");
  const actName = new Map(outline.acts.map((act) => [act.id, act.name]));
  const reading = (words: number) =>
    readingStats(words, options.wordsPerPage, options.wordsPerMinute);

  let table: TableData;
  let bars;
  if (level === "scene") {
    table = {
      name: "scenes",
      header: ["Scene", "#", "Chapter", "Act", "Status", "Words", "Pages", "Minutes"],
      rows: outline.scenes.map((s) => [
        s.name,
        s.position,
        s.chapterName,
        actName.get(s.actId) ?? "",
        STATUS_LABEL[s.status] ?? s.status,
        s.words,
        reading(s.words).pages,
        reading(s.words).minutes,
      ]),
      render: (row, column) => {
        const scene = outline.scenes[row];
        return column === 0 && scene ? (
          <Link className="underline-offset-2 hover:underline" href={writeHref(novelId, scene.id)}>
            {scene.name}
          </Link>
        ) : null;
      },
    };
    bars = outline.scenes.map((s) => ({
      id: s.id,
      label: `${String(s.position)}. ${s.name}`,
      detail: s.chapterName,
      value: s.words,
      href: writeHref(novelId, s.id),
    }));
  } else if (level === "chapter") {
    table = {
      name: "chapters",
      header: ["Chapter", "Act", "Scenes", "Words", "Pages", "Minutes"],
      rows: outline.chapters.map((c) => [
        c.name,
        actName.get(c.actId) ?? "",
        c.scenes,
        c.words,
        reading(c.words).pages,
        reading(c.words).minutes,
      ]),
    };
    bars = outline.chapters.map((c) => ({
      id: c.id,
      label: c.name,
      detail: `${actName.get(c.actId) ?? ""} · ${plural(c.scenes, "scene", "scenes")}`,
      value: c.words,
    }));
  } else {
    table = {
      name: "acts",
      header: ["Act", "Chapters", "Scenes", "Words", "Pages", "Minutes"],
      rows: outline.acts.map((a) => [
        a.name,
        a.chapters,
        a.scenes,
        a.words,
        reading(a.words).pages,
        reading(a.words).minutes,
      ]),
    };
    bars = outline.acts.map((a) => ({
      id: a.id,
      label: a.name,
      detail: plural(a.chapters, "chapter", "chapters"),
      value: a.words,
    }));
  }
  const biggest = [...table.rows].sort(
    (a, b) => Number(b[level === "scene" ? 5 : 3]) - Number(a[level === "scene" ? 5 : 3]),
  )[0];

  return (
    <ChartSection
      title={`Words by ${level}`}
      summary={
        biggest
          ? `${plural(table.rows.length, level, `${level}s`)} in story order; the longest is ${String(biggest[0])}.`
          : "No words yet."
      }
      novelTitle={novelTitle}
      table={table}
      controls={
        <SelectField
          label="Show words by"
          hideLabel
          value={level}
          onChange={(event) => {
            setLevel(event.target.value as typeof level);
          }}
          options={[
            { value: "act", label: "By act" },
            { value: "chapter", label: "By chapter" },
            { value: "scene", label: "By scene" },
          ]}
        />
      }
    >
      <BarList bars={bars} label={`Words by ${level}`} unit="words" />
    </ChartSection>
  );
}

interface GridRow {
  id: string;
  name: string;
  detail: string;
  /** Open the entry in the Codex panel; labels have nothing to open. */
  entryId: string | null;
  swatch: string | null;
}

interface GridMark {
  /** 0 = empty … 4 = strongest. */
  level: number;
  /** A visible mark for manual presence. */
  text: string;
  /** What a screen reader and the tooltip say. */
  describe: string;
}

const LEVEL_FILL = [
  "transparent",
  "color-mix(in srgb, var(--color-accent) 25%, transparent)",
  "color-mix(in srgb, var(--color-accent) 45%, transparent)",
  "color-mix(in srgb, var(--color-accent) 70%, transparent)",
  "var(--color-accent)",
];

/** Rows × scenes, as a real table: scene and row headers, text in every filled cell. */
function SceneGrid({
  label,
  corner,
  rows,
  scenes,
  mark,
  pendingScenes,
  novelId,
}: {
  label: string;
  /** Heading of the name column, e.g. "Entry (scenes)". */
  corner: string;
  rows: GridRow[];
  scenes: ReviewScene[];
  mark: (rowId: string, sceneId: string) => GridMark | null;
  pendingScenes: Set<string>;
  novelId: string;
}) {
  const codex = useOptionalCodex();
  return (
    <div className="max-h-[32rem] overflow-auto rounded-[var(--radius-panel)] border border-rule">
      <table className="border-collapse text-xs">
        <caption className="sr-only">{label}</caption>
        <thead className="sticky top-0 z-10 bg-surface">
          <tr>
            <th
              scope="col"
              className="sticky left-0 z-20 bg-surface px-2 py-1 text-left font-normal text-ink-muted"
            >
              {corner}
            </th>
            {scenes.map((scene) => (
              <th key={scene.id} scope="col" className="px-0 py-1 font-normal">
                <Link
                  href={writeHref(novelId, scene.id)}
                  title={`${scene.name} (${scene.chapterName})`}
                  className="inline-block w-6 text-center tabular-nums hover:underline"
                >
                  <span aria-hidden>{scene.position}</span>
                  <span className="sr-only">
                    Scene {scene.position}: {scene.name}, {scene.chapterName}
                  </span>
                  {pendingScenes.has(scene.id) ? (
                    <span>
                      <span aria-hidden>†</span>
                      <span className="sr-only"> (detected counts updating)</span>
                    </span>
                  ) : null}
                </Link>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th
                scope="row"
                className="sticky left-0 z-[5] max-w-[12rem] bg-surface px-2 py-0.5 text-left font-normal"
              >
                <span className="flex items-center gap-1.5">
                  {row.swatch ? (
                    <span
                      aria-hidden
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ background: row.swatch }}
                    />
                  ) : null}
                  {row.entryId && codex ? (
                    <button
                      type="button"
                      className="truncate text-left hover:underline"
                      onClick={() => {
                        if (row.entryId) codex.openEntry(row.entryId);
                      }}
                    >
                      {row.name}
                    </button>
                  ) : (
                    <span className="truncate">{row.name}</span>
                  )}
                  <span className="shrink-0 text-ink-muted">{row.detail}</span>
                </span>
              </th>
              {scenes.map((scene) => {
                const cell = mark(row.id, scene.id);
                return (
                  <td key={scene.id} className="p-px">
                    <span
                      title={cell?.describe}
                      className="flex size-6 items-center justify-center rounded-[3px] border border-rule/60 font-semibold"
                      style={{ background: LEVEL_FILL[cell?.level ?? 0] }}
                    >
                      {cell ? (
                        <>
                          <span aria-hidden>{cell.text}</span>
                          <span className="sr-only">{cell.describe}</span>
                        </>
                      ) : null}
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const mentionLevel = (mentions: number) =>
  mentions === 0 ? 0 : mentions === 1 ? 1 : mentions <= 3 ? 2 : mentions <= 7 ? 3 : 4;

function AppearancesView({
  data,
  outline,
  options,
  novelTitle,
}: {
  data: ReviewDto;
  outline: Outline;
  options: ReviewOptions;
  novelTitle: string;
}) {
  const [type, setType] = useState<CodexType>("character");
  const novelId = data.structure.novelId;
  const rows = appearances(data, outline, options, [type]).sort(
    (a, b) => b.scenes - a.scenes || a.entry.name.localeCompare(b.entry.name),
  );
  const presence = presenceMap(data.cells);
  const pendingScenes = new Set(data.index.sceneIds);
  const position = (n: number | null) => (n === null ? null : n);
  const table: TableData = {
    name: `${CODEX_TYPE_LABEL[type].toLowerCase()} appearances`,
    header: [
      "Entry",
      "Scenes appearing",
      "POV or manual",
      "Detected",
      "Mentions",
      "First scene",
      "Last scene",
    ],
    rows: rows.map((r): Cell[] => [
      r.entry.name,
      r.scenes,
      r.manualScenes,
      r.detectedScenes,
      r.mentions,
      position(r.firstPosition),
      position(r.lastPosition),
    ]),
  };
  const shown = rows.slice(0, MAX_GRID_ROWS);
  const typeName = CODEX_TYPE_LABEL[type].toLowerCase();

  return (
    <ChartSection
      title="Appearance heatmap"
      summary={
        rows.length === 0
          ? `No active ${typeName} entries.`
          : `${plural(rows.length, "entry", "entries")} across ${plural(outline.scenes.length, "scene", "scenes")}. Darker cells have more detected mentions; P marks point of view, M a manual reference.`
      }
      novelTitle={novelTitle}
      table={table}
      controls={
        <SelectField
          label="Codex type"
          hideLabel
          value={type}
          onChange={(event) => {
            setType(event.target.value as CodexType);
          }}
          options={CODEX_TYPES.map((t) => ({ value: t, label: CODEX_TYPE_LABEL[t] }))}
        />
      }
    >
      {rows.length === 0 ? (
        <p className="text-ink-muted">
          Add {typeName} entries in the Codex, or link them to scenes as POV or references, and they
          appear here.
        </p>
      ) : (
        <>
          <SceneGrid
            label={`Appearances of ${typeName} entries by scene`}
            corner="Entry (scenes)"
            rows={shown.map((r) => ({
              id: r.entry.id,
              name: r.entry.name,
              detail: `(${String(r.scenes)})`,
              entryId: r.entry.id,
              swatch: null,
            }))}
            scenes={outline.scenes}
            pendingScenes={pendingScenes}
            novelId={novelId}
            mark={(entryId, sceneId) => {
              const cell = presence.get(sceneId)?.get(entryId);
              if (!cell) return null;
              const mentions = options.countDetected ? cell.mentions : 0;
              if (!cell.manual && mentions === 0) return null;
              const parts = [
                cell.pov ? "POV" : cell.manual ? "manual reference" : null,
                cell.mentions > 0
                  ? `${plural(cell.mentions, "detected mention", "detected mentions")}${options.countDetected ? "" : " (not counted)"}`
                  : null,
              ].filter(Boolean);
              return {
                level: mentionLevel(mentions),
                text: cell.manual ? (cell.pov ? "P" : "M") : "",
                describe: parts.join(", "),
              };
            }}
          />
          <p className="text-xs text-ink-muted">
            P = point of view · M = manual reference · shading = detected mentions (1, 2–3, 4–7, 8
            or more)
            {rows.length > MAX_GRID_ROWS
              ? ` · showing the ${String(MAX_GRID_ROWS)} entries with most appearances; the table and CSV have all ${String(rows.length)}`
              : ""}
          </p>
        </>
      )}
    </ChartSection>
  );
}

function NumberChoice({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-control">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isInteger(next) && next >= min && next <= max) onChange(next);
        }}
        className="h-8 w-16 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2"
      />
    </label>
  );
}

function CharactersView({
  data,
  outline,
  options,
  novelTitle,
  setCrowdedAbove,
  setAbsenceScenes,
}: {
  data: ReviewDto;
  outline: Outline;
  options: ReviewOptions;
  novelTitle: string;
  setCrowdedAbove: (n: number) => void;
  setAbsenceScenes: (n: number) => void;
}) {
  const novelId = data.structure.novelId;
  const cast = charactersPerScene(data, outline, options);
  const absences = longAbsences(data, outline, options);
  const names = new Map(data.entries.map((entry) => [entry.id, entry.name]));
  const crowded = cast.filter((c) => c.crowded).length;
  const characters = data.entries.filter((e) => e.type === "character").length;
  const sceneName = (position: number) => outline.scenes[position - 1]?.name ?? "";

  const castTable: TableData = {
    name: "characters per scene",
    header: ["Scene", "#", "Chapter", "Characters", "Crowded", "Who"],
    rows: cast.map((c) => [
      c.scene.name,
      c.scene.position,
      c.scene.chapterName,
      c.count,
      c.crowded ? "Yes" : "No",
      c.entryIds.map((id) => names.get(id) ?? "").join("; "),
    ]),
  };
  const absenceTable: TableData = {
    name: "long absences",
    header: ["Character", "Missing scenes", "From scene", "To scene", "Returns"],
    rows: absences.map((a) => [
      a.entry.name,
      a.scenes,
      `${String(a.from)}. ${sceneName(a.from)}`,
      `${String(a.to)}. ${sceneName(a.to)}`,
      a.untilEnd ? "No (absent to the end)" : "Yes",
    ]),
  };

  if (characters === 0) {
    return (
      <p className="text-ink-muted">
        No active character entries yet. Add characters in the Codex and this view shows how many
        appear in each scene and who is missing for long stretches.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-8">
      <ChartSection
        title="Characters per scene"
        summary={`${plural(crowded, "crowded scene", "crowded scenes")} (more than ${String(options.crowdedAbove)} characters) out of ${String(cast.length)}.`}
        novelTitle={novelTitle}
        table={castTable}
        controls={
          <NumberChoice
            label="Crowded above"
            value={options.crowdedAbove}
            min={1}
            max={50}
            onChange={setCrowdedAbove}
          />
        }
      >
        <BarList
          label="Characters per scene"
          unit="characters"
          bars={cast.map((c) => ({
            id: c.scene.id,
            label: `${String(c.scene.position)}. ${c.scene.name}`,
            detail: c.scene.chapterName,
            value: c.count,
            valueText: plural(c.count, "character", "characters"),
            href: writeHref(novelId, c.scene.id),
            ...(c.crowded ? { flag: "Crowded" } : {}),
          }))}
        />
      </ChartSection>
      <ChartSection
        title="Long absences"
        summary={
          absences.length === 0
            ? `No character is missing for ${String(options.absenceScenes)} scenes or more after being introduced.`
            : `${plural(absences.length, "absence", "absences")} of ${String(options.absenceScenes)} scenes or more after a character is introduced.`
        }
        novelTitle={novelTitle}
        table={absenceTable}
        controls={
          <NumberChoice
            label="At least"
            value={options.absenceScenes}
            min={2}
            max={500}
            onChange={setAbsenceScenes}
          />
        }
      >
        {absences.length === 0 ? null : (
          <BarList
            label="Long absences"
            unit="scenes"
            bars={absences.map((a, i) => ({
              id: `${a.entry.id}:${String(i)}`,
              label: a.entry.name,
              detail: `Scenes ${String(a.from)}–${String(a.to)}${a.untilEnd ? ", to the end" : ""}`,
              value: a.scenes,
              valueText: plural(a.scenes, "scene", "scenes"),
            }))}
          />
        )}
      </ChartSection>
    </div>
  );
}

function CoverageView({
  data,
  outline,
  options,
  novelTitle,
}: {
  data: ReviewDto;
  outline: Outline;
  options: ReviewOptions;
  novelTitle: string;
}) {
  const [show, setShow] = useState<"all" | "subplot" | "label">("all");
  const novelId = data.structure.novelId;
  const all = coverage(data, outline, options);
  const rows = all.filter((row) => show === "all" || row.kind === show);
  const presence = presenceMap(data.cells);
  const table: TableData = {
    name: "subplots and labels",
    header: ["Name", "Kind", "Scenes", "First scene", "Last scene", "Scene numbers"],
    rows: rows.map((r) => [
      r.name,
      r.kind === "label" ? "Label" : "Subplot",
      r.scenes,
      r.firstPosition,
      r.lastPosition,
      outline.scenes
        .filter((s) => r.sceneIds.has(s.id))
        .map((s) => s.position)
        .join(" "),
    ]),
  };
  return (
    <ChartSection
      title="Subplot and label matrix"
      summary={
        all.length === 0
          ? "No subplot entries or scene labels yet."
          : `${plural(rows.length, "row", "rows")} across ${plural(outline.scenes.length, "scene", "scenes")}.`
      }
      novelTitle={novelTitle}
      table={table}
      controls={
        <SelectField
          label="Show"
          hideLabel
          value={show}
          onChange={(event) => {
            setShow(event.target.value as typeof show);
          }}
          options={[
            { value: "all", label: "Subplots and labels" },
            { value: "subplot", label: "Subplots only" },
            { value: "label", label: "Labels only" },
          ]}
        />
      }
    >
      {rows.length === 0 ? (
        <p className="text-ink-muted">
          Add subplot entries in the Codex and link them to scenes, or put labels on scenes in the
          Plan, and they appear here.
        </p>
      ) : (
        <>
          <SceneGrid
            label="Subplots and labels by scene"
            corner="Name (kind)"
            rows={rows.slice(0, MAX_GRID_ROWS).map((r) => ({
              id: `${r.kind}:${r.id}`,
              name: r.name,
              detail: r.kind === "label" ? "(label)" : "(subplot)",
              entryId: r.kind === "subplot" ? r.id : null,
              swatch: r.color ? LABEL_SWATCH[r.color as LabelColor] : null,
            }))}
            scenes={outline.scenes}
            pendingScenes={new Set(data.index.sceneIds)}
            novelId={novelId}
            mark={(rowId, sceneId) => {
              const [kind, id = ""] = rowId.split(":");
              const row = rows.find((r) => r.kind === kind && r.id === id);
              if (!row?.sceneIds.has(sceneId)) return null;
              if (kind === "label") return { level: 3, text: "L", describe: "labelled" };
              const cell = presence.get(sceneId)?.get(id);
              return {
                level: cell?.manual ? 3 : 2,
                text: cell?.manual ? "M" : "",
                describe: [
                  cell?.manual ? "manual reference" : null,
                  cell?.mentions
                    ? plural(cell.mentions, "detected mention", "detected mentions")
                    : null,
                ]
                  .filter(Boolean)
                  .join(", "),
              };
            }}
          />
          <p className="text-xs text-ink-muted">
            M = manual reference · L = label on the scene · lighter cells = subplot found only by
            detected mentions
          </p>
        </>
      )}
    </ChartSection>
  );
}
