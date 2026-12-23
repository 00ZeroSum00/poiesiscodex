"use client";

import { useId, type ReactNode } from "react";
import type { ExcerptDto } from "@/shared/schemas/search.ts";

// How a result of either kind of search looks.

export const TYPE_LABEL: Record<string, string> = {
  character: "Character",
  location: "Location",
  item: "Item",
  lore: "Lore",
  subplot: "Subplot",
  other: "Other",
};

function Mark({ excerpt }: { excerpt: ExcerptDto | null }) {
  if (!excerpt) return null;
  return (
    <span className="block truncate text-xs text-ink-muted">
      {excerpt.before}
      <mark className="rounded-sm bg-accent-wash px-0.5 text-ink">{excerpt.match}</mark>
      {excerpt.after}
    </span>
  );
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded border border-rule px-1 text-label text-ink-muted">
      {children}
    </span>
  );
}

export function Group({
  title,
  more,
  children,
}: {
  title: string;
  more: boolean;
  children: ReactNode[];
}) {
  const headingId = useId();
  if (children.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="mt-2">
      <h3
        id={headingId}
        className="px-2 py-1 text-label font-semibold tracking-wide text-ink-muted uppercase"
      >
        {title}
        {more ? (
          <span className="font-normal normal-case"> · more not shown, refine the search</span>
        ) : null}
      </h3>
      <ul>{children}</ul>
    </section>
  );
}

export function Result({
  icon,
  title,
  meta,
  badge,
  excerpt,
  passage,
  onSelect,
  disabled = false,
}: {
  icon: ReactNode;
  title: string;
  meta: (string | null)[];
  badge: string | null;
  excerpt: ExcerptDto | null;
  /** The passage itself, for a result found by meaning. */
  passage?: string;
  onSelect: () => void;
  disabled?: boolean;
}) {
  const details = meta.filter((item): item is string => Boolean(item)).join(" · ");
  return (
    <li>
      <button
        type="button"
        data-result
        disabled={disabled}
        onClick={onSelect}
        className="flex w-full items-start gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-sunken focus-visible:bg-accent-wash disabled:opacity-60"
      >
        <span className="mt-0.5 shrink-0 text-ink-muted">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2">
            <span className="truncate font-medium">{title}</span>
            {badge ? <Badge>{badge}</Badge> : null}
          </span>
          {details ? (
            <span className="block truncate text-xs text-ink-muted">{details}</span>
          ) : null}
          <Mark excerpt={excerpt} />
          {passage ? (
            <span className="mt-0.5 line-clamp-3 text-control whitespace-pre-line text-ink-muted">
              {passage}
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}
