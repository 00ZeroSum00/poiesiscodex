"use client";

import { Maximize, Minus, Plus, RotateCcw } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/ui/dialog.tsx";
import { IconButton } from "@/components/ui/icon-button.tsx";
import { TypeMark, legendLines } from "@/features/graph/graph-marks.tsx";
import { SaveImage } from "@/features/graph/save-image.tsx";
import { GraphStage, type GraphMemory, type StageHandlers } from "@/features/graph/graph-stage.ts";
import {
  neighbourToward,
  nodeDescription,
  sceneCount,
  type AdjacentDto,
  type CompanionDto,
  type Direction,
  type GraphNodeDto,
  type GraphView,
  type Point,
} from "@/shared/graph/graph.ts";
import { CODEX_TYPES, CODEX_TYPE_PLURAL, type CodexType } from "@/shared/schemas/codex.ts";

// The graph picture for World → Graph (P14-07, P17-06). The picture itself is a canvas
// (`GraphStage`: motion, dragging, pan and zoom); over it lies one real button per entry, so
// keyboards and screen readers use the graph too. One entry at a time is in the tab order;
// arrow keys move along its links, Page Up/Down go through every entry in list order, Enter
// opens it on its Mentions tab.

const ARROWS: Record<string, { direction: Direction; x: number; y: number }> = {
  ArrowLeft: { direction: "left", x: 60, y: 0 },
  ArrowRight: { direction: "right", x: -60, y: 0 },
  ArrowUp: { direction: "up", x: 0, y: 60 },
  ArrowDown: { direction: "down", x: 0, y: -60 },
};

export function GraphCanvas({
  view,
  adjacent,
  company,
  memory,
  emphasised,
  onEmphasise,
  focusId,
  onFocus,
  onOpen,
  onPair,
  title,
  places,
  onPlace,
  onReset,
}: {
  view: GraphView;
  adjacent: Map<string, AdjacentDto[]>;
  company: Map<string, CompanionDto[]>;
  memory: GraphMemory;
  /** The novel's title, for the saved image. */
  title: string;
  /** Places kept on the server. */
  places: ReadonlyMap<string, Point>;
  onPlace: (id: string, at: Point | null) => void;
  /** Removes every kept place; false when that failed. */
  onReset: () => Promise<boolean>;
  emphasised: ReadonlySet<CodexType>;
  onEmphasise: (types: ReadonlySet<CodexType>) => void;
  focusId: string | null;
  onFocus: (id: string | null) => void;
  onOpen: (id: string) => void;
  onPair: (a: string, b: string) => void;
}) {
  const [status, setStatus] = useState("");
  const [tip, setTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const zoomText = useRef<HTMLSpanElement>(null);
  const stage = useRef<GraphStage | null>(null);
  const moved = useRef(false);
  const handlers = useRef<StageHandlers | null>(null);
  const tabStop = focusId ?? view.nodes[0]?.id ?? null;
  const types = useMemo(
    () => CODEX_TYPES.filter((type) => view.nodes.some((n) => n.type === type)),
    [view.nodes],
  );

  useEffect(() => {
    handlers.current = { onFocus, onOpen, onPair, onTip: setTip, onPlace };
  }, [onFocus, onOpen, onPair, onPlace]);

  useEffect(() => {
    if (!box.current || !canvas.current || !layer.current || !zoomText.current) return;
    const made = new GraphStage(
      box.current,
      canvas.current,
      layer.current,
      zoomText.current,
      memory,
      {
        onFocus: (id) => handlers.current?.onFocus(id),
        onOpen: (id) => handlers.current?.onOpen(id),
        onPair: (a, b) => handlers.current?.onPair(a, b),
        onTip: (next) => handlers.current?.onTip(next),
        onPlace: (id, at) => handlers.current?.onPlace(id, at),
      },
    );
    stage.current = made;
    return () => {
      made.destroy();
      stage.current = null;
    };
  }, [memory]);

  // Before the view, so the first picture starts from the kept places.
  useEffect(() => {
    stage.current?.setPlaces(places);
  }, [places]);

  useEffect(() => {
    stage.current?.setView(view);
  }, [view]);

  useEffect(() => {
    stage.current?.setEmphasis(emphasised);
  }, [emphasised]);

  // After a keyboard move, bring the entry into view and give it focus.
  useEffect(() => {
    const byKey = moved.current;
    moved.current = false;
    stage.current?.setFocus(focusId, byKey);
    if (byKey && focusId)
      layer.current
        ?.querySelector<HTMLElement>(`[data-node="${CSS.escape(focusId)}"]`)
        ?.focus({ preventScroll: true });
  }, [focusId]);

  const moveTo = (id: string) => {
    moved.current = true;
    setStatus("");
    onFocus(id);
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const id = (event.target as HTMLElement).dataset.node;
    const index = view.nodes.findIndex((n) => n.id === id);
    const node = view.nodes[index];
    if (!node || event.ctrlKey || event.metaKey || event.altKey) return;
    const arrow = ARROWS[event.key];
    const go = (next: GraphNodeDto | undefined) => {
      event.preventDefault();
      if (next) moveTo(next.id);
    };
    if (arrow && event.shiftKey) {
      event.preventDefault();
      stage.current?.pan(arrow.x, arrow.y);
    } else if (arrow) {
      event.preventDefault();
      const next = neighbourToward(
        node.id,
        [...(adjacent.get(node.id) ?? []), ...(company.get(node.id) ?? [])].map((l) => l.other.id),
        stage.current?.positions() ?? new Map(),
        arrow.direction,
      );
      if (next) moveTo(next);
      else {
        onFocus(node.id);
        setStatus(`No link of ${node.name} leads ${arrow.direction}.`);
      }
    } else if (event.key === "PageDown") go(view.nodes[(index + 1) % view.nodes.length]);
    else if (event.key === "PageUp")
      go(view.nodes[(index - 1 + view.nodes.length) % view.nodes.length]);
    else if (event.key === "Home") go(view.nodes[0]);
    else if (event.key === "End") go(view.nodes[view.nodes.length - 1]);
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onFocus(node.id);
      onOpen(node.id);
    } else if (event.key === "Escape" && focusId) {
      event.preventDefault();
      onFocus(null);
    } else if (event.key === "+" || event.key === "=") stage.current?.zoom(1.25);
    else if (event.key === "-") stage.current?.zoom(0.8);
    else if (event.key === "0") stage.current?.fit();
  };

  return (
    <div className="flex flex-col gap-2">
      <fieldset className="flex flex-wrap items-center gap-2 text-sm">
        <legend className="sr-only">Emphasise</legend>
        <span aria-hidden className="font-medium">
          Emphasise
        </span>
        {types.map((type) => {
          const on = emphasised.has(type);
          return (
            <label
              key={type}
              className={`flex cursor-pointer items-center gap-1.5 rounded-full border py-0.5 pr-3 pl-1.5 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent ${on ? "border-accent bg-accent-wash font-medium" : "border-rule"}`}
            >
              <input
                type="checkbox"
                className="sr-only"
                checked={on}
                onChange={() => {
                  const next = new Set(emphasised);
                  if (on) next.delete(type);
                  else next.add(type);
                  onEmphasise(next);
                }}
              />
              <TypeMark type={type} />
              {CODEX_TYPE_PLURAL[type]}
            </label>
          );
        })}
      </fieldset>
      <div className="relative">
        <div
          ref={box}
          className="relative h-[min(68vh,44rem)] min-h-80 cursor-grab touch-none overflow-hidden rounded-[var(--radius-panel)] border border-rule bg-surface select-none"
          data-testid="graph-frame"
          data-relations={view.edges.length}
          data-together={view.together.length}
        >
          <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 size-full" />
          <div
            ref={layer}
            role="group"
            aria-label="Relation graph"
            aria-describedby="graph-keys"
            className="absolute top-0 left-0 origin-top-left"
            onKeyDown={onKey}
            onFocus={(event) => {
              const id = event.target.dataset.node;
              if (id && id !== focusId) onFocus(id);
            }}
            onClick={(event) => {
              // Only clicks made without a pointer (a screen reader's): the stage handles the rest.
              const id = (event.target as HTMLElement).dataset.node;
              if (event.detail === 0 && id) {
                onFocus(id);
                onOpen(id);
              }
            }}
          >
            <NodeButtons view={view} adjacent={adjacent} company={company} tabStop={tabStop} />
          </div>
          {tip ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute z-10 max-w-64 -translate-x-1/2 -translate-y-[calc(100%+10px)] rounded-[var(--radius-control)] border border-rule bg-paper px-2 py-1 text-xs shadow-float"
              style={{ left: `clamp(8rem, ${String(tip.x)}px, calc(100% - 8rem))`, top: tip.y }}
            >
              {tip.text}
            </div>
          ) : null}
        </div>
        <div className="absolute top-2 right-2 z-10 flex items-center gap-1 rounded-[var(--radius-control)] border border-rule bg-paper px-1 text-sm">
          <IconButton
            label="Zoom out"
            icon={<Minus size={14} aria-hidden />}
            onClick={() => stage.current?.zoom(0.8)}
          />
          <span ref={zoomText} className="w-12 text-center tabular-nums">
            100%
          </span>
          <IconButton
            label="Zoom in"
            icon={<Plus size={14} aria-hidden />}
            onClick={() => stage.current?.zoom(1.25)}
          />
          <IconButton
            label="Show everything"
            icon={<Maximize size={14} aria-hidden />}
            onClick={() => stage.current?.fit()}
          />
          <ConfirmDialog
            title="Reset the layout?"
            description={`${places.size === 1 ? "The entry you placed goes" : `The ${String(places.size)} entries you placed go`} back to finding ${places.size === 1 ? "its" : "their"} own place. The entries themselves don't change.`}
            confirmLabel="Reset layout"
            onConfirm={async () => {
              if (await onReset()) stage.current?.reset();
            }}
            trigger={(ask) => (
              <Button
                variant="ghost"
                onClick={() => {
                  if (places.size > 0) ask();
                  else stage.current?.reset();
                }}
              >
                <RotateCcw size={14} aria-hidden /> Reset layout
              </Button>
            )}
          />
        </div>
      </div>
      <p id="graph-keys" className="text-xs text-ink-muted">
        Drag an entry to place it (it stays there next time), double-click it to let it go; drag the
        background to move around; scroll or pinch to zoom. Keyboard: arrows follow links, Page Up
        and Page Down go through every entry, Enter opens it, Shift with arrows moves the view, + −
        0 zoom.
      </p>
      <p role="status" className="min-h-5 text-sm text-ink-muted">
        {status}
      </p>
      <GraphLegend view={view} />
      <SaveImage title={title} picture={() => stage.current?.picture() ?? null} />
    </div>
  );
}

function spoken(node: GraphNodeDto, relations: AdjacentDto[], company: CompanionDto[]): string {
  const parts = relations.slice(0, 8).map((a) => `${a.label} ${a.other.name}`);
  if (relations.length > 8) parts.push(`and ${String(relations.length - 8)} more`);
  const beside = company.slice(0, 5).map((c) => `${c.other.name} in ${sceneCount(c.scenes)}`);
  if (company.length > 5) beside.push(`and ${String(company.length - 5)} more`);
  return `${nodeDescription(node, relations.length)}${parts.length ? `: ${parts.join("; ")}` : ""}.${
    beside.length ? ` Appears with ${beside.join(", ")}.` : ""
  }`;
}

/** The buttons over the drawing; only their positions change while it moves (GraphStage). */
const NodeButtons = memo(function NodeButtons({
  view,
  adjacent,
  company,
  tabStop,
}: {
  view: GraphView;
  adjacent: Map<string, AdjacentDto[]>;
  company: Map<string, CompanionDto[]>;
  tabStop: string | null;
}) {
  const labels = useMemo(
    () =>
      new Map(
        view.nodes.map((n) => [n.id, spoken(n, adjacent.get(n.id) ?? [], company.get(n.id) ?? [])]),
      ),
    [view, adjacent, company],
  );
  return view.nodes.map((node) => (
    <button
      key={node.id}
      type="button"
      tabIndex={node.id === tabStop ? 0 : -1}
      aria-label={labels.get(node.id)}
      data-node={node.id}
      // The selected entry's ring is drawn on the canvas.
      className="absolute top-0 left-0 size-[30px] cursor-[inherit] rounded-full outline-none"
    />
  ));
});

function GraphLegend({ view }: { view: GraphView }) {
  const shown = legendLines(view);
  return (
    <div
      className="flex flex-wrap gap-x-5 gap-y-2 text-xs text-ink-muted"
      aria-label="Legend"
      role="group"
    >
      {shown.map(({ key, label, style }) => (
        <span key={key} className="flex items-center gap-1.5">
          <svg width="38" height="10" viewBox="0 0 38 10" aria-hidden="true">
            <line
              x1="1"
              y1="5"
              x2={style.arrow ? 30 : 37}
              y2="5"
              stroke={style.stroke}
              strokeWidth={style.width}
              strokeDasharray={style.dash.join(" ")}
            />
            {style.arrow ? <path d="M30,1 L37,5 L30,9 z" fill={style.stroke} /> : null}
          </svg>
          {label}
        </span>
      ))}
    </div>
  );
}
