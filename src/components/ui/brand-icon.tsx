import { cn } from "@/components/ui/cn.ts";
import type { BrandIconName } from "@/shared/ui/brand-icon-names.ts";

// The owner's icon set (ADR-049): glowing tiles served from /brand/icons. Decorative by
// default — the button, link or heading next to it carries the accessible name. Small
// controls (chevrons, drag handles, close, ⋯) stay as Lucide line icons in --ink.
export function BrandIcon({
  name,
  size = 24,
  label,
  className,
}: {
  name: BrandIconName;
  size?: number;
  /** Give a label only when the icon is the sole content that names something. */
  label?: string;
  className?: string;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static, pre-sized local asset
    <img
      src={`/brand/icons/${name}.webp`}
      width={size}
      height={size}
      alt={label ?? ""}
      aria-hidden={label ? undefined : true}
      draggable={false}
      decoding="async"
      className={cn("shrink-0 select-none", className)}
    />
  );
}
