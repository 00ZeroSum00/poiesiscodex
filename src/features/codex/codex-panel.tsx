"use client";

import { Columns2, Maximize2, PanelRight, PanelTop, PictureInPicture2, X } from "lucide-react";
import { Dialog as RadixDialog } from "radix-ui";
import {
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type MouseEvent,
} from "react";
import { cn } from "@/components/ui/cn.ts";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { useCodex } from "@/features/codex/codex-context.tsx";
import { EntryPanel } from "@/features/codex/entry-panel.tsx";
import { SnippetPanel } from "@/features/codex/snippet-panel.tsx";
import { useWide } from "@/features/codex/use-wide.ts";
import { KeepTabButton } from "@/features/tabs/tab-row.tsx";
import { useWorkingTabs } from "@/features/tabs/tabs-context.tsx";
import { useLayout } from "@/features/theme/theme-provider.tsx";
import {
  PANEL_SPLIT_MAX,
  PANEL_SPLIT_MIN,
  PANEL_WIDTH_MAX,
  PANEL_WIDTH_MIN,
  type PanelMode,
} from "@/shared/schemas/preferences.ts";

// The panel manager (ADR-066): an entry or snippet shown beside the page — floating over
// it, pinned at 320–420 px, or as a 30–70 % split — and as a drawer below 1024 px. The mode,
// width and split are saved in the user's layout preferences.

const MODES: { mode: PanelMode; label: string; icon: ReactNode }[] = [
  {
    mode: "floating",
    label: "Float over the page",
    icon: <PictureInPicture2 size={15} aria-hidden />,
  },
  { mode: "pinned", label: "Pin beside the page", icon: <PanelRight size={15} aria-hidden /> },
  { mode: "split", label: "Split the page", icon: <Columns2 size={15} aria-hidden /> },
  { mode: "full", label: "Open in the main area", icon: <Maximize2 size={15} aria-hidden /> },
];

function PanelBody() {
  const { panel } = useCodex();
  if (!panel) return null;
  return panel.kind === "entry" ? (
    <EntryPanel
      key={panel.id}
      id={panel.id}
      {...(panel.tab ? { openOn: { tab: panel.tab, ask: panel.ask ?? 0 } } : {})}
    />
  ) : (
    <SnippetPanel key={panel.id} id={panel.id} />
  );
}

function PanelHeader({ showModes }: { showModes: boolean }) {
  const { panel, closePanel, leaveMain } = useCodex();
  const { layout, updateLayout } = useLayout();
  const { keep, open } = useWorkingTabs();
  const main = panel?.main === true;
  return (
    <div className="sticky top-0 z-10 flex items-center gap-1 border-b border-rule bg-surface px-2 py-1">
      <span className="flex-1 text-xs font-semibold tracking-wide text-ink-muted uppercase">
        {panel?.kind === "snippet" ? "Musing" : "Codex"}
      </span>
      {panel && !main ? (
        <IconButton
          label="Open in a tab"
          icon={<PanelTop size={15} aria-hidden />}
          onClick={() => {
            const item = {
              kind: panel.kind === "entry" ? "entry" : "musing",
              id: panel.id,
            } as const;
            if (keep(item)) void open(item);
          }}
        />
      ) : null}
      {panel && main ? (
        <KeepTabButton
          item={{ kind: panel.kind === "entry" ? "entry" : "musing", id: panel.id }}
          what={panel.kind === "entry" ? "entry" : "musing"}
        />
      ) : null}
      {showModes ? (
        <div role="group" aria-label="Panel position" className="flex">
          {MODES.map((item) => (
            <IconButton
              key={item.mode}
              label={item.label}
              aria-pressed={main ? item.mode === "full" : layout.panel.mode === item.mode}
              icon={item.icon}
              className="aria-pressed:bg-accent-wash"
              onClick={() => {
                if (main && item.mode === "full") return;
                leaveMain();
                updateLayout({ panel: { mode: item.mode } });
              }}
            />
          ))}
        </div>
      ) : null}
      <IconButton
        label={main ? "Back to the page" : "Close panel"}
        icon={<X size={16} aria-hidden />}
        onClick={closePanel}
      />
    </div>
  );
}

/** A drag-and-keyboard separator between the page and the panel. */
function Resizer({
  label,
  value,
  min,
  max,
  step,
  toValue,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  /** Converts a pointer's distance from the right edge of the container into a value. */
  toValue: (fromRight: number, containerWidth: number) => number;
  onCommit: (value: number) => void;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const container = useRef<HTMLElement | null>(null);
  const clamp = (n: number) => Math.round(Math.min(max, Math.max(min, n)));
  const shown = drag ?? value;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (drag === null || !container.current) return;
    const box = container.current.getBoundingClientRect();
    setDrag(clamp(toValue(box.right - event.clientX, box.width)));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={shown}
      tabIndex={0}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        container.current = event.currentTarget.closest("[data-panel-area]");
        setDrag(value);
      }}
      onPointerMove={move}
      onPointerUp={() => {
        if (drag !== null && drag !== value) onCommit(drag);
        setDrag(null);
      }}
      onPointerCancel={() => {
        setDrag(null);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        const delta = event.key === "ArrowLeft" ? step : event.key === "ArrowRight" ? -step : 0;
        if (delta) {
          event.preventDefault();
          onCommit(clamp(value + delta));
        }
      }}
      className="absolute top-0 -left-1 z-20 h-full w-2 cursor-col-resize touch-none hover:bg-accent/30 focus-visible:bg-accent/40"
      style={drag !== null ? { boxShadow: "inset 0 0 0 1px var(--color-accent)" } : undefined}
    />
  );
}

/** Wraps the page: shows the open entry or snippet beside it, over it or in a drawer. */
export function PanelArea({ children }: { children: ReactNode }) {
  const { panel, closePanel } = useCodex();
  const { layout, updateLayout } = useLayout();
  const wide = useWide();
  const mode = layout.panel.mode;
  const full = panel !== null && (panel.main === true || (wide && mode === "full"));
  // The page keeps one place in the tree whether or not a panel is open, and in every panel
  // mode, so opening an entry never remounts it (its filters, selection and unsaved state stay).
  return (
    <div
      data-panel-area
      className={cn("flex min-w-0 flex-1", wide && panel && mode === "floating" && "relative")}
    >
      <div className={full ? "hidden" : "flex min-w-0 flex-1"}>{children}</div>
      {panel ? (
        <PanelFrame
          panel={panel}
          wide={wide}
          closePanel={closePanel}
          layout={layout}
          updateLayout={updateLayout}
        />
      ) : null}
    </div>
  );
}

function PanelFrame({
  panel,
  wide,
  closePanel,
  layout,
  updateLayout,
}: {
  panel: NonNullable<ReturnType<typeof useCodex>["panel"]>;
  wide: boolean;
  closePanel: () => void;
  layout: ReturnType<typeof useLayout>["layout"];
  updateLayout: ReturnType<typeof useLayout>["updateLayout"];
}) {
  // Where the panel covers the page, following a link in it shows the page it leads to.
  const closeOnLink = (event: MouseEvent<HTMLElement>) => {
    const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
    if (!link || link.getAttribute("target") === "_blank" || link.hasAttribute("download")) return;
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    closePanel();
  };

  if (!wide && !panel.main) {
    return (
      <RadixDialog.Root
        open
        onOpenChange={(open) => {
          if (!open) closePanel();
        }}
      >
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="fixed inset-0 z-40 bg-scrim" />
          <RadixDialog.Content
            onClick={closeOnLink}
            className="fixed inset-y-0 right-0 z-50 flex w-[min(30rem,94vw)] flex-col overflow-y-auto border-l border-rule bg-paper shadow-dialog animate-[drawer-in_180ms_var(--ease-out)]"
          >
            <RadixDialog.Title className="sr-only">
              {panel.kind === "snippet" ? "Musing" : "Codex entry"}
            </RadixDialog.Title>
            <RadixDialog.Description className="sr-only">
              Shown beside your page
            </RadixDialog.Description>
            <PanelHeader showModes={false} />
            <PanelBody />
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    );
  }

  const mode = panel.main ? "full" : layout.panel.mode;
  if (mode === "floating") {
    return (
      <aside
        aria-label={panel.kind === "snippet" ? "Musing" : "Codex entry"}
        className="absolute top-3 right-3 bottom-3 z-30 flex w-[min(24rem,45vw)] flex-col overflow-y-auto rounded-[var(--radius-panel)] border border-rule bg-paper shadow-dialog"
      >
        <PanelHeader showModes />
        <PanelBody />
      </aside>
    );
  }

  if (mode === "full") {
    // The page stays mounted (unsaved text, scroll position) but out of view.
    return (
      <aside
        aria-label={panel.kind === "snippet" ? "Musing" : "Codex entry"}
        onClick={closeOnLink}
        data-panel-main=""
        className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-paper"
      >
        <PanelHeader showModes={wide} />
        <div className="mx-auto w-full max-w-3xl">
          <PanelBody />
        </div>
      </aside>
    );
  }

  const pinned = mode === "pinned";
  return (
    <aside
      aria-label={panel.kind === "snippet" ? "Musing" : "Codex entry"}
      className={cn("relative flex shrink-0 flex-col border-l border-rule bg-paper")}
      style={{ width: pinned ? layout.panel.width : `${String(layout.panel.split)}%` }}
    >
      {pinned ? (
        <Resizer
          label="Resize panel"
          value={layout.panel.width}
          min={PANEL_WIDTH_MIN}
          max={PANEL_WIDTH_MAX}
          step={16}
          toValue={(fromRight) => fromRight}
          onCommit={(width) => {
            updateLayout({ panel: { width } });
          }}
        />
      ) : (
        <Resizer
          label="Resize split"
          value={layout.panel.split}
          min={PANEL_SPLIT_MIN}
          max={PANEL_SPLIT_MAX}
          step={5}
          toValue={(fromRight, total) => (fromRight / total) * 100}
          onCommit={(split) => {
            updateLayout({ panel: { split } });
          }}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <PanelHeader showModes />
        <PanelBody />
      </div>
    </aside>
  );
}
