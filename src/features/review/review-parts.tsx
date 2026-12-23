"use client";

import { Download, Table2, BarChart3 } from "lucide-react";
import Link from "next/link";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button.tsx";
import { csvFileName, toCsv } from "@/shared/review/csv.ts";

// Building blocks for the Review workspace (ADR-104): every chart has a heading, a one-line
// summary, a table with the same numbers and a CSV download (ADR-105). Bars and grids are
// plain HTML with text on every mark, so nothing depends on colour alone.

export type Cell = string | number | boolean | null;

export interface TableData {
  /** Used in the CSV file name. */
  name: string;
  header: string[];
  rows: Cell[][];
  /** Optional rendering for a cell (links); the CSV always uses the raw value. */
  render?: (row: number, column: number) => ReactNode;
}

export function downloadCsv(novelTitle: string, table: TableData): void {
  const blob = new Blob([toCsv(table.header, table.rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = csvFileName(novelTitle, table.name);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

const show = (value: Cell): string =>
  value === null ? "—" : typeof value === "number" ? value.toLocaleString() : String(value);

export function DataTable({ table, caption }: { table: TableData; caption: string }) {
  return (
    <div className="max-h-[32rem] overflow-auto rounded-[var(--radius-panel)] border border-rule">
      <table className="w-full border-collapse text-control">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 bg-surface">
          <tr>
            {table.header.map((name, column) => (
              <th
                key={name}
                scope="col"
                className={`border-b border-rule px-2 py-1.5 text-left font-semibold ${
                  typeof table.rows[0]?.[column] === "number" ? "text-right" : ""
                }`}
              >
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={r} className="border-b border-rule last:border-b-0">
              {row.map((value, column) => {
                const content = table.render?.(r, column) ?? show(value);
                return column === 0 ? (
                  <th key={column} scope="row" className="px-2 py-1 text-left font-normal">
                    {content}
                  </th>
                ) : (
                  <td
                    key={column}
                    className={`px-2 py-1 ${typeof value === "number" ? "text-right tabular-nums" : ""}`}
                  >
                    {content}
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

/**
 * A chart section: heading, summary, chart or table (the author chooses; the choice is a
 * button) and a CSV download of the table.
 */
export function ChartSection({
  title,
  summary,
  novelTitle,
  table,
  children,
  controls,
}: {
  title: string;
  summary: ReactNode;
  novelTitle: string;
  table: TableData;
  children: ReactNode;
  controls?: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id={headingId} className="text-heading font-semibold">
            {title}
          </h2>
          <p className="text-control text-ink-muted">{summary}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {controls}
          <Button
            aria-label={`${asTable ? "Show as chart" : "Show as table"}: ${title}`}
            icon={asTable ? <BarChart3 size={16} aria-hidden /> : <Table2 size={16} aria-hidden />}
            onClick={() => {
              setAsTable(!asTable);
            }}
          >
            {asTable ? "Show as chart" : "Show as table"}
          </Button>
          <Button
            disabled={table.rows.length === 0}
            aria-label={`CSV: download ${title} as a spreadsheet file`}
            icon={<Download size={16} aria-hidden />}
            onClick={() => {
              downloadCsv(novelTitle, table);
            }}
          >
            CSV
          </Button>
        </div>
      </div>
      {asTable ? <DataTable table={table} caption={title} /> : children}
    </section>
  );
}

export interface Bar {
  id: string;
  label: string;
  /** Text after the label, e.g. the chapter. */
  detail?: string;
  value: number;
  /** Shown instead of the number. */
  valueText?: string;
  href?: string;
  /** A warning mark with its own text (never colour alone). */
  flag?: string;
}

/** Horizontal bars in story order; the value is written at the end of each bar. */
export function BarList({ bars, label, unit }: { bars: Bar[]; label: string; unit: string }) {
  const max = Math.max(1, ...bars.map((bar) => bar.value));
  return (
    <ol aria-label={label} className="flex max-h-[32rem] flex-col gap-1 overflow-auto pr-1">
      {bars.map((bar) => {
        const name = bar.href ? (
          <Link href={bar.href} className="truncate underline-offset-2 hover:underline">
            {bar.label}
          </Link>
        ) : (
          <span className="truncate">{bar.label}</span>
        );
        return (
          <li
            key={bar.id}
            className="grid grid-cols-[minmax(7rem,14rem)_1fr] items-center gap-2 text-control"
          >
            <span className="flex min-w-0 flex-col leading-tight">
              {name}
              {bar.detail ? (
                <span className="truncate text-xs text-ink-muted">{bar.detail}</span>
              ) : null}
            </span>
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className={`h-3 rounded-r-[4px] ${bar.flag ? "bg-warn" : "bg-accent"}`}
                style={{
                  width: `${String((bar.value / max) * 100)}%`,
                  minWidth: bar.value ? 2 : 0,
                }}
              />
              <span className="shrink-0 tabular-nums">
                {bar.valueText ?? `${bar.value.toLocaleString()} ${unit}`}
                {bar.flag ? (
                  <span className="ml-1 rounded-full border border-warn px-1.5 text-xs">
                    {bar.flag}
                  </span>
                ) : null}
              </span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string | undefined;
}) {
  return (
    <div className="flex min-w-28 flex-col">
      <dt className="text-xs text-ink-muted">{label}</dt>
      <dd className="text-title font-semibold tabular-nums">{value}</dd>
      {note ? <dd className="text-xs text-ink-muted">{note}</dd> : null}
    </div>
  );
}
