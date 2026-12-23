import { cn } from "@/components/ui/cn.ts";

// The PoiesisCodex logo (owner-supplied artwork, ADR-049). The mark is the logo's emblem on
// a rounded tile; the full logo with its wordmark appears on the sign-in and setup pages.
export function LogoMark({ size = 28, title }: { size?: number; title?: string }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static, pre-sized local asset
    <img
      src="/brand/mark.webp"
      width={size}
      height={size}
      alt={title ?? ""}
      aria-hidden={title ? undefined : true}
      draggable={false}
      className="shrink-0 rounded-[22%]"
    />
  );
}

export function FullLogo({ size = 160 }: { size?: number }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- static, pre-sized local asset
    <img src="/brand/logo.webp" width={size} height={size} alt="PoiesisCodex" draggable={false} />
  );
}

/** "Poiesis" in ink, "Codex" in the brand gradient, as in the logo. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark size={28} />
      <span className="text-[0.9375rem] font-semibold text-ink">
        Poiesis<span className="brand-text">Codex</span>
      </span>
    </span>
  );
}
