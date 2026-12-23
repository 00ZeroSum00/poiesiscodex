"use client";

import { ArrowLeftRight, BookMarked, Eye, Tag, User } from "lucide-react";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { useOptionalCodex } from "@/features/codex/codex-context.tsx";
import { LABEL_SWATCH, usePlan } from "@/features/plan/plan-shared.tsx";
import { chapterName, sceneName } from "@/features/plan/structure-ops.ts";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import {
  CODEX_TYPES,
  CODEX_TYPE_LABEL,
  type MatrixCellDto,
  type MatrixDto,
} from "@/shared/schemas/codex.ts";
import { MATRIX_SOURCES } from "@/shared/schemas/preferences.ts";
import type { SceneDto, StructureDto } from "@/shared/schemas/structure.ts";

// Matrix view (PLN-008, ADR-074): story order against chosen Codex entries, POV characters
// or labels. A real table: scene and column headers are <th> with scope, and every mark has
// text as well as an icon. Swapping puts the scenes across the top instead.

const MAX_COLUMNS = 40;

const SOURCE_LABEL: Record<(typeof MATRIX_SOURCES)[number], string> = {
  type: "Codex type",
  category: "Category",
  tag: "Tag",
  field: "Field value",
  pov: "Point of view",
  labels: "Labels",
};

interface Column {
  id: string;
  name: string;
  /** Codex entries open in the panel; labels have nothing to open. */
  entryId: string | null;
  swatch: string | null;
}

interface SceneRow {
  scene: SceneDto;
  name: string;
}

interface Group {
  id: string;
  name: string;
  scenes: SceneRow[];
}

function groupsOf(structure: StructureDto, numbers: Map<string, number>): Group[] {
  return structure.acts.flatMap((act) =>
    act.chapters.map((chapter) => ({
      id: chapter.id,
      name: chapterName(chapter, numbers),
      scenes: chapter.scenes.map((scene) => ({ scene, name: sceneName(scene) })),
    })),
  );
}

function sourceChoices(matrix: MatrixDto, source: (typeof MATRIX_SOURCES)[number]) {
  if (source === "type")
    return CODEX_TYPES.map((type) => ({ value: type, label: CODEX_TYPE_LABEL[type] }));
  if (source === "category") {
    const names = [...new Set(matrix.entries.map((entry) => entry.category).filter(Boolean))];
    return names.sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name }));
  }
  if (source === "tag") {
    const names = [...new Set(matrix.entries.flatMap((entry) => entry.tags))];
    return names.sort((a, b) => a.localeCompare(b)).map((name) => ({ value: name, label: name }));
  }
  if (source === "field") {
    return matrix.fields.flatMap((field) =>
      field.options.map((option) => ({
        value: `${field.id}:${option.id}`,
        label: `${field.label}: ${option.label}`,
      })),
    );
  }
  return [];
}

export function MatrixView({
  structure,
  matrix,
}: {
  structure: StructureDto;
  matrix: MatrixDto | null;
}) {
  const { numbers } = usePlan();
  const { layout, updateLayout } = useLayout();
  const codex = useOptionalCodex();
  const { matrixSource: source, matrixValue: value, matrixSwap: swap } = layout.plan;

  if (!matrix) {
    return (
      <p className="text-ink-muted" aria-busy>
        Loading the matrix…
      </p>
    );
  }

  const choices = sourceChoices(matrix, source);
  const chosen = choices.some((choice) => choice.value === value)
    ? value
    : (choices[0]?.value ?? "");
  const groups = groupsOf(structure, numbers.chapters).filter((group) => group.scenes.length > 0);
  const sceneIds = new Set(groups.flatMap((group) => group.scenes.map((row) => row.scene.id)));

  let columns: Column[];
  if (source === "labels") {
    columns = structure.labels.map((label) => ({
      id: label.id,
      name: label.name,
      entryId: null,
      swatch: LABEL_SWATCH[label.color],
    }));
  } else {
    const povIds = new Set(
      matrix.cells
        .filter((cell) => cell.pov && sceneIds.has(cell.sceneId))
        .map((cell) => cell.entryId),
    );
    const [fieldId, optionId] = chosen.split(":");
    columns = matrix.entries
      .filter((entry) =>
        source === "type"
          ? entry.type === chosen
          : source === "category"
            ? entry.category === chosen
            : source === "tag"
              ? entry.tags.includes(chosen)
              : source === "field"
                ? fieldId !== undefined && entry.choices[fieldId] === optionId
                : povIds.has(entry.id),
      )
      .map((entry) => ({ id: entry.id, name: entry.name, entryId: entry.id, swatch: null }));
  }
  const hidden = Math.max(0, columns.length - MAX_COLUMNS);
  columns = columns.slice(0, MAX_COLUMNS);

  const cellMap = new Map<string, MatrixCellDto>(
    matrix.cells.map((cell) => [`${cell.sceneId}:${cell.entryId}`, cell]),
  );
  const content = (
    scene: SceneDto,
    column: Column,
  ): { node: ReactNode; open?: () => void } | null => {
    if (source === "labels") {
      if (!scene.labelIds.includes(column.id)) return null;
      return {
        node: (
          <span className="inline-flex items-center gap-1">
            <Tag size={12} aria-hidden />
            Labelled
          </span>
        ),
      };
    }
    const cell = cellMap.get(`${scene.id}:${column.id}`);
    if (!cell) return null;
    if (source === "pov" && !cell.pov) return null;
    const parts: ReactNode[] = [];
    if (cell.pov) {
      parts.push(
        <span key="pov" className="inline-flex items-center gap-0.5 font-medium text-ink">
          <User size={12} aria-hidden />
          POV
        </span>,
      );
    }
    if (source !== "pov" && cell.reference) {
      parts.push(
        <span key="ref" className="inline-flex items-center gap-0.5">
          <BookMarked size={12} aria-hidden />
          Linked
        </span>,
      );
    }
    if (source !== "pov" && cell.mentions > 0) {
      parts.push(
        <span key="men" className="inline-flex items-center gap-0.5">
          <Eye size={12} aria-hidden />
          {cell.pov || cell.reference
            ? `${String(cell.mentions)}×`
            : cell.mentions === 1
              ? "Mentioned"
              : `Mentioned ${String(cell.mentions)}×`}
        </span>,
      );
    }
    if (parts.length === 0) return null;
    const jump = codex?.jumpToMention;
    return {
      node: <span className="flex flex-col items-start gap-0.5">{parts}</span>,
      ...(cell.mentions > 0 && jump
        ? {
            open: () => {
              jump({ sceneId: scene.id, entryId: column.id, occurrence: 0 });
            },
          }
        : {}),
    };
  };

  const cellBody = (scene: SceneDto, column: Column, label: string) => {
    const found = content(scene, column);
    if (!found) return <span className="sr-only">Not present</span>;
    if (!found.open) return found.node;
    return (
      <button
        type="button"
        className="rounded px-0.5 text-left hover:bg-sunken"
        onClick={found.open}
      >
        <span className="sr-only">{label}: </span>
        {found.node}
        <span className="sr-only"> (show in Write)</span>
      </button>
    );
  };

  const columnHeader = (column: Column) =>
    column.entryId && codex ? (
      <button
        type="button"
        className="text-left font-semibold hover:underline"
        onClick={() => {
          if (column.entryId) codex.openEntry(column.entryId);
        }}
      >
        {column.name}
      </button>
    ) : (
      <span className="inline-flex items-center gap-1 font-semibold">
        {column.swatch ? (
          <span aria-hidden className="size-2 rounded-full" style={{ background: column.swatch }} />
        ) : null}
        {column.name}
      </span>
    );

  const sceneHeader = (row: SceneRow) => (
    <Link
      href={`/novels/${structure.novelId}/write?scene=${row.scene.id}`}
      className={row.scene.title ? "hover:underline" : "text-ink-muted italic hover:underline"}
    >
      {row.name}
    </Link>
  );

  const controls = (
    <div className="flex flex-wrap items-end gap-3">
      <SelectField
        label="Columns from"
        value={source}
        options={MATRIX_SOURCES.map((item) => ({ value: item, label: SOURCE_LABEL[item] }))}
        onChange={(event) => {
          const next = MATRIX_SOURCES.find((item) => item === event.target.value);
          if (next) updateLayout({ plan: { matrixSource: next } });
        }}
      />
      {choices.length > 0 ? (
        <SelectField
          label={SOURCE_LABEL[source]}
          value={chosen}
          options={choices}
          onChange={(event) => {
            updateLayout({ plan: { matrixValue: event.target.value } });
          }}
        />
      ) : null}
      <Button
        icon={<ArrowLeftRight size={16} aria-hidden />}
        aria-pressed={swap}
        onClick={() => {
          updateLayout({ plan: { matrixSwap: !swap } });
        }}
      >
        Swap rows and columns
      </Button>
    </div>
  );

  const emptyMessage =
    groups.length === 0
      ? "There are no scenes to show."
      : columns.length === 0
        ? source === "labels"
          ? "This novel has no labels yet."
          : source === "pov"
            ? "No scene has a Codex entry as its point of view yet."
            : choices.length === 0
              ? `There is nothing to choose for ${SOURCE_LABEL[source].toLowerCase()} yet.`
              : "No Codex entries match this choice."
        : null;

  return (
    <div data-testid="plan-matrix" className="flex flex-col gap-3">
      {controls}
      {emptyMessage ? (
        <p className="text-ink-muted">{emptyMessage}</p>
      ) : (
        <div className="max-h-[70vh] overflow-auto rounded-[var(--radius-panel)] border border-rule">
          <table className="min-w-full border-separate border-spacing-0 text-xs">
            <caption className="sr-only">
              {swap
                ? `Story matrix: ${SOURCE_LABEL[source].toLowerCase()} by scene`
                : `Story matrix: scenes by ${SOURCE_LABEL[source].toLowerCase()}`}
            </caption>
            {swap ? (
              <>
                <thead>
                  <tr>
                    <td
                      className="sticky top-0 left-0 z-30 border-b border-rule bg-surface"
                      rowSpan={2}
                    />
                    {groups.map((group) => (
                      <th
                        key={group.id}
                        scope="colgroup"
                        colSpan={group.scenes.length}
                        className="sticky top-0 z-20 border-b border-l border-rule bg-surface px-2 py-1 text-left whitespace-nowrap"
                      >
                        {group.name}
                      </th>
                    ))}
                  </tr>
                  <tr>
                    {groups.flatMap((group) =>
                      group.scenes.map((row) => (
                        <th
                          key={row.scene.id}
                          scope="col"
                          className="sticky top-7 z-20 min-w-28 border-b border-l border-rule bg-surface px-2 py-1 text-left font-medium"
                        >
                          {sceneHeader(row)}
                        </th>
                      )),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {columns.map((column) => (
                    <tr key={column.id}>
                      <th
                        scope="row"
                        className="sticky left-0 z-10 border-b border-rule bg-surface px-2 py-1 text-left whitespace-nowrap"
                      >
                        {columnHeader(column)}
                      </th>
                      {groups.flatMap((group) =>
                        group.scenes.map((row) => (
                          <td
                            key={row.scene.id}
                            className="border-b border-l border-rule px-2 py-1 align-top"
                          >
                            {cellBody(row.scene, column, `${column.name} in ${row.name}`)}
                          </td>
                        )),
                      )}
                    </tr>
                  ))}
                </tbody>
              </>
            ) : (
              <>
                <thead>
                  <tr>
                    <th
                      scope="col"
                      className="sticky top-0 left-0 z-30 border-b border-rule bg-surface px-2 py-1 text-left"
                    >
                      Scene
                    </th>
                    {columns.map((column) => (
                      <th
                        key={column.id}
                        scope="col"
                        className="sticky top-0 z-20 min-w-24 border-b border-l border-rule bg-surface px-2 py-1 text-left"
                      >
                        {columnHeader(column)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {groups.map((group) => (
                    <Fragment key={group.id}>
                      <tr>
                        <th
                          scope="rowgroup"
                          colSpan={columns.length + 1}
                          className="sticky left-0 border-b border-rule bg-sunken px-2 py-1 text-left"
                        >
                          {group.name}
                        </th>
                      </tr>
                      {group.scenes.map((row) => (
                        <tr key={row.scene.id}>
                          <th
                            scope="row"
                            className="sticky left-0 z-10 max-w-56 border-b border-rule bg-paper px-2 py-1 text-left font-medium"
                          >
                            {sceneHeader(row)}
                          </th>
                          {columns.map((column) => (
                            <td
                              key={column.id}
                              className="border-b border-l border-rule px-2 py-1 align-top"
                            >
                              {cellBody(row.scene, column, `${column.name} in ${row.name}`)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                </tbody>
              </>
            )}
          </table>
        </div>
      )}
      {hidden > 0 ? (
        <p className="text-xs text-ink-muted">
          {hidden} more {hidden === 1 ? "column is" : "columns are"} not shown. Choose a narrower
          set.
        </p>
      ) : null}
    </div>
  );
}
