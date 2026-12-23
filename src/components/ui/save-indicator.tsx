import { AlertTriangle, Check, CloudOff, Loader2, PenLine } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/components/ui/cn.ts";
import { SAVE_STATE_COPY, type SaveState, type SaveTone } from "@/shared/ui/save-state.ts";

const TONE: Record<SaveTone, string> = {
  neutral: "text-ink-muted",
  ok: "text-ok",
  warn: "text-warn",
  danger: "text-danger",
};

const ICON: Record<SaveState, ReactNode> = {
  idle: null,
  dirty: <PenLine size={14} aria-hidden />,
  saving: <Loader2 size={14} aria-hidden className="animate-spin" />,
  saved: <Check size={14} aria-hidden />,
  offline: <CloudOff size={14} aria-hidden />,
  conflict: <AlertTriangle size={14} aria-hidden />,
  error: <AlertTriangle size={14} aria-hidden />,
};

/** Save state as words plus an icon, never colour alone (UI-010). */
export function SaveIndicator({ state }: { state: SaveState }) {
  const copy = SAVE_STATE_COPY[state];
  return (
    <span
      role="status"
      aria-live="polite"
      data-save-state={state}
      className={cn("inline-flex min-h-5 items-center gap-1.5 text-xs", TONE[copy.tone])}
    >
      {ICON[state]}
      {copy.label}
    </span>
  );
}
