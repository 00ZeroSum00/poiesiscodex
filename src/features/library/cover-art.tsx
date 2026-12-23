import { cn } from "@/components/ui/cn.ts";
import type { CoverDto } from "@/shared/schemas/library.ts";

// Cover artwork for library cards (LIB-002, LIB-005). Without an uploaded cover, a
// placeholder is drawn from the design tokens: an original "bound book" with a spine
// band, the title's initial and one of a few line motifs chosen from the title, so
// placeholders are stable and distinguishable without being random noise.

function hash(text: string): number {
  let value = 2166136261;
  for (const char of text) {
    value ^= char.codePointAt(0) ?? 0;
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function Motif({ kind }: { kind: number }) {
  const stroke = { stroke: "var(--accent)", strokeWidth: 1.2, fill: "none", opacity: 0.55 };
  switch (kind) {
    case 0:
      return (
        <g {...stroke}>
          <circle cx="60" cy="118" r="22" />
          <circle cx="60" cy="118" r="34" />
          <circle cx="60" cy="118" r="46" />
        </g>
      );
    case 1:
      return (
        <g {...stroke}>
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <line key={i} x1="18" x2="102" y1={92 + i * 9} y2={92 + i * 9} />
          ))}
        </g>
      );
    case 2:
      return (
        <g {...stroke}>
          <path d="M18 140 Q40 96 60 120 T102 100" />
          <path d="M18 152 Q40 108 60 132 T102 112" />
        </g>
      );
    default:
      return (
        <g {...stroke}>
          <path d="M60 86 L92 118 L60 150 L28 118 Z" />
          <path d="M60 100 L78 118 L60 136 L42 118 Z" />
        </g>
      );
  }
}

export function PlaceholderCover({ title, className }: { title: string; className?: string }) {
  const initial = Array.from(title.trim())[0]?.toUpperCase() ?? "?";
  const kind = hash(title) % 4;
  return (
    <svg
      viewBox="0 0 120 180"
      role="img"
      aria-label={`Placeholder cover for ${title}`}
      className={cn("block h-full w-full", className)}
    >
      <rect width="120" height="180" fill="var(--surface)" />
      <rect width="10" height="180" fill="var(--accent-wash)" />
      <line x1="10" x2="10" y1="0" y2="180" stroke="var(--rule)" />
      <text
        x="64"
        y="64"
        textAnchor="middle"
        fontFamily="var(--font-manuscript)"
        fontSize="38"
        fill="var(--ink)"
      >
        {initial}
      </text>
      <Motif kind={kind} />
    </svg>
  );
}

export function CoverArt({
  cover,
  title,
  size = "thumb",
  className,
}: {
  cover: CoverDto | null;
  title: string;
  size?: "thumb" | "cover";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "aspect-[2/3] overflow-hidden rounded-[var(--radius-control)] border border-rule bg-surface",
        className,
      )}
    >
      {cover ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated same-origin asset; image optimisation is off in next.config
        <img
          src={size === "thumb" ? cover.thumbUrl : cover.coverUrl}
          alt={cover.altText || `Cover of ${title}`}
          className="block h-full w-full object-cover"
          loading="lazy"
          decoding="async"
        />
      ) : (
        <PlaceholderCover title={title} />
      )}
    </div>
  );
}
