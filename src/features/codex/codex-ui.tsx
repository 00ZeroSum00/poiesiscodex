"use client";

import { BrandIcon } from "@/components/ui/brand-icon.tsx";
import { cn } from "@/components/ui/cn.ts";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import type { CodexType, ScopeDto } from "@/shared/schemas/codex.ts";
import type { LabelColor } from "@/shared/schemas/structure.ts";
import type { BrandIconName } from "@/shared/ui/brand-icon-names.ts";

// Small shared pieces of the Codex UI.

export const TYPE_ICON: Record<CodexType, BrandIconName> = {
  character: "character-profile",
  location: "location-pin",
  item: "crystals",
  lore: "lore-book",
  subplot: "plot-branches",
  other: "compass-notes",
};

/** The entry's picture, or its type icon on its colour. */
export function EntryAvatar({
  type,
  thumbnail,
  color,
  size = 28,
}: {
  type: CodexType;
  thumbnail: string | null;
  color: LabelColor | null;
  size?: number;
}) {
  if (thumbnail) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin asset
      <img
        src={thumbnail}
        alt=""
        aria-hidden
        width={size}
        height={size}
        className="shrink-0 rounded-[var(--radius-control)] object-cover"
        style={{ width: size, height: size }}
      />
    );
  }
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-[var(--radius-control)] bg-sunken"
      style={{
        width: size,
        height: size,
        boxShadow: color ? `inset 0 -3px 0 ${LABEL_SWATCH[color]}` : undefined,
      }}
    >
      <BrandIcon name={TYPE_ICON[type]} size={Math.round(size * 0.85)} />
    </span>
  );
}

export function ScopeBadge({ scope, className }: { scope: ScopeDto; className?: string }) {
  if (scope.kind !== "series") return null;
  return (
    <span
      title={`Shared by every book of ${scope.title}`}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border border-rule px-1.5 text-label text-ink-muted",
        className,
      )}
    >
      Series
    </span>
  );
}
