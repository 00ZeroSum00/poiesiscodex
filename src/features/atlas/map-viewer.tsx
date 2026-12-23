"use client";

import { Crosshair, Minus, Plus, RotateCcw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import { Button } from "@/components/ui/button.tsx";
import { LABEL_SWATCH } from "@/features/plan/plan-shared.tsx";
import { labelPoint, type MapPoint } from "@/shared/atlas/geometry.ts";
import type { MapFeatureDto } from "@/shared/schemas/atlas.ts";

// The map picture with its markers and regions (P14-05, ADR-129). Points are fractions of the
// image; the picture is fitted to the frame and then moved and zoomed with one transform, so
// nothing stored depends on screen size or zoom. Wheel, drag, the buttons and the keyboard
// (arrows to pan, + and − to zoom, 0 to reset) all move the view. While placing, a click — or
// Enter at the crosshair in the middle of the view — gives the point. The picture is drawn for
// sighted readers; the feature list beside it is its accessible equal.

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 8;
const PAN_STEP = 60;
const HIT_RADIUS = 14;

interface View {
  zoom: number;
  /** Offset of the fitted picture, in screen pixels. */
  x: number;
  y: number;
}

export interface MapViewerHandle {
  /** Brings a point to the middle of the view, zooming in to at least `zoom`. */
  centreOn: (point: MapPoint, zoom?: number) => void;
  focus: () => void;
}

const colourOf = (feature: { color: string | null }) =>
  feature.color ? LABEL_SWATCH[feature.color as keyof typeof LABEL_SWATCH] : "var(--accent)";

/** Whether a point lies inside a polygon (ray casting; points as fractions of the image). */
function inside(point: MapPoint, polygon: readonly MapPoint[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (!a || !b) continue;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    )
      hit = !hit;
  }
  return hit;
}

export function MapViewer({
  ref,
  title,
  altText,
  src,
  width,
  height,
  features,
  selectedId,
  placing,
  draft,
  onPlace,
  onSelect,
  onEscape,
}: {
  ref?: Ref<MapViewerHandle>;
  title: string;
  altText: string;
  src: string;
  /** The picture's natural size (null when unknown: treated as square). */
  width: number | null;
  height: number | null;
  /** The features to draw (those on hidden layers already left out). */
  features: MapFeatureDto[];
  selectedId: string | null;
  /** What a click or Enter does: give a point, or (null) select a feature. */
  placing: string | null;
  /** Points of a region being drawn. */
  draft: MapPoint[];
  onPlace: (point: MapPoint) => void;
  onSelect: (id: string | null) => void;
  onEscape?: (() => void) | undefined;
}) {
  const W = width ?? 1000;
  const H = height ?? 1000;
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ zoom: 1, x: 0, y: 0 });
  const drag = useRef<{
    id: number;
    sx: number;
    sy: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);

  // The picture fitted inside the frame (letterboxed), before zoom and pan.
  const fit = size.w > 0 && size.h > 0 ? Math.min(size.w / W, size.h / H) : 0;
  const baseW = W * fit;
  const baseH = H * fit;
  const left = (size.w - baseW) / 2;
  const top = (size.h - baseH) / 2;

  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);

  /** Keeps the middle of the view over the picture, so placing at the crosshair is on the map. */
  const clamp = useCallback(
    (next: View): View => {
      const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next.zoom));
      const cx = size.w / 2 - left;
      const cy = size.h / 2 - top;
      return {
        zoom,
        x: Math.min(cx, Math.max(cx - baseW * zoom, next.x)),
        y: Math.min(cy, Math.max(cy - baseH * zoom, next.y)),
      };
    },
    [size.w, size.h, left, top, baseW, baseH],
  );

  /** Zooms keeping the picture point under (sx, sy) — frame pixels — where it is. */
  const zoomAt = useCallback(
    (factor: number, sx = size.w / 2, sy = size.h / 2) => {
      setView((current) => {
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current.zoom * factor));
        const px = sx - left;
        const py = sy - top;
        const ux = (px - current.x) / current.zoom;
        const uy = (py - current.y) / current.zoom;
        return clamp({ zoom, x: px - ux * zoom, y: py - uy * zoom });
      });
    },
    [clamp, left, top, size.w, size.h],
  );

  // The wheel zooms (it must be a non-passive listener to keep the page from scrolling).
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      zoomAt(event.deltaY < 0 ? 1.25 : 0.8, event.clientX - rect.left, event.clientY - rect.top);
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      node.removeEventListener("wheel", wheel);
    };
  }, [zoomAt]);

  // A new frame size keeps the view valid.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- re-fit after a resize
    setView((current) => clamp(current));
  }, [clamp]);

  /** The picture point (fractions) at the middle of the view. */
  const centre = useCallback((): MapPoint => {
    if (baseW === 0) return { x: 0.5, y: 0.5 };
    const px = size.w / 2 - left;
    const py = size.h / 2 - top;
    return {
      x: Math.min(1, Math.max(0, (px - view.x) / view.zoom / baseW)),
      y: Math.min(1, Math.max(0, (py - view.y) / view.zoom / baseH)),
    };
  }, [baseW, baseH, left, top, size.w, size.h, view]);

  useImperativeHandle(
    ref,
    () => ({
      centreOn: (point, zoom = 1) => {
        setView((current) => {
          const z = Math.max(current.zoom, zoom);
          return clamp({
            zoom: z,
            x: size.w / 2 - left - point.x * baseW * z,
            y: size.h / 2 - top - point.y * baseH * z,
          });
        });
      },
      focus: () => {
        // Scrolled into view at once (a browser's own focus scroll may come later and move the
        // map under the pointer), then focused for the keyboard.
        frame.current?.scrollIntoView({ block: "nearest" });
        frame.current?.focus({ preventScroll: true });
      },
    }),
    [clamp, size.w, size.h, left, top, baseW, baseH],
  );

  /** The picture point under a pointer, from the frame's own coordinates. */
  function pointAt(clientX: number, clientY: number): MapPoint | null {
    const node = frame.current;
    if (!node || baseW === 0) return null;
    const rect = node.getBoundingClientRect();
    const x = (clientX - rect.left - left - view.x) / view.zoom / baseW;
    const y = (clientY - rect.top - top - view.y) / view.zoom / baseH;
    if (x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { x, y };
  }

  /** The feature under a point: markers first (by distance on screen), then the top region. */
  function featureAt(point: MapPoint): string | null {
    const scale = baseW * view.zoom;
    const scaleY = baseH * view.zoom;
    let best: { id: string; distance: number } | null = null;
    for (const feature of features) {
      if (feature.kind !== "marker") continue;
      const p = feature.points[0];
      if (!p) continue;
      const distance = Math.hypot((p.x - point.x) * scale, (p.y - point.y) * scaleY);
      if (distance <= HIT_RADIUS && (!best || distance < best.distance))
        best = { id: feature.id, distance };
    }
    if (best) return best.id;
    for (const feature of [...features].reverse())
      if (feature.kind === "region" && inside(point, feature.points)) return feature.id;
    return null;
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = {
      id: event.pointerId,
      sx: event.clientX,
      sy: event.clientY,
      x: view.x,
      y: view.y,
      moved: false,
    };
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.sx;
    const dy = event.clientY - current.sy;
    if (!current.moved && Math.hypot(dx, dy) < 5) return;
    current.moved = true;
    setView((v) => clamp({ ...v, x: current.x + dx, y: current.y + dy }));
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    drag.current = null;
    if (!current || current.id !== event.pointerId || current.moved) return;
    const point = pointAt(event.clientX, event.clientY);
    if (!point) return;
    if (placing) onPlace(point);
    else onSelect(featureAt(point));
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const pan = (dx: number, dy: number) => {
      setView((v) => clamp({ ...v, x: v.x + dx, y: v.y + dy }));
    };
    const handled = (() => {
      switch (event.key) {
        case "ArrowLeft":
          pan(PAN_STEP, 0);
          return true;
        case "ArrowRight":
          pan(-PAN_STEP, 0);
          return true;
        case "ArrowUp":
          pan(0, PAN_STEP);
          return true;
        case "ArrowDown":
          pan(0, -PAN_STEP);
          return true;
        case "+":
        case "=":
          zoomAt(1.25);
          return true;
        case "-":
        case "_":
          zoomAt(0.8);
          return true;
        case "0":
          setView(clamp({ zoom: 1, x: 0, y: 0 }));
          return true;
        case "Enter":
        case " ":
          if (!placing) return false;
          onPlace(centre());
          return true;
        case "Escape":
          if (!onEscape) return false;
          onEscape();
          return true;
        default:
          return false;
      }
    })();
    if (handled) event.preventDefault();
  }

  // Sizes in picture units that look the same on screen at any zoom.
  const unit = baseW > 0 ? W / (baseW * view.zoom) : 1;
  const point = (p: MapPoint) => `${String(p.x * W)},${String(p.y * H)}`;
  const zoomLabel = `${String(Math.round(view.zoom * 100))}%`;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="secondary"
          aria-label="Zoom in"
          icon={<Plus size={14} aria-hidden />}
          disabled={view.zoom >= MAX_ZOOM}
          onClick={() => {
            zoomAt(1.25);
          }}
        />
        <Button
          variant="secondary"
          aria-label="Zoom out"
          icon={<Minus size={14} aria-hidden />}
          disabled={view.zoom <= MIN_ZOOM}
          onClick={() => {
            zoomAt(0.8);
          }}
        />
        <Button
          variant="ghost"
          icon={<RotateCcw size={14} aria-hidden />}
          onClick={() => {
            setView(clamp({ zoom: 1, x: 0, y: 0 }));
          }}
        >
          Reset view
        </Button>
        <span className="ml-1 text-xs text-ink-muted" aria-live="polite">
          Zoom {zoomLabel}
        </span>
      </div>
      <div
        ref={frame}
        role="application"
        aria-roledescription="map"
        aria-label={`${title}. Arrow keys move the map, plus and minus zoom, 0 resets.${placing ? " Enter places a point at the crosshair; Escape stops." : ""}`}
        tabIndex={0}
        data-testid="map-frame"
        data-zoom={view.zoom}
        className={`relative h-[55vh] min-h-72 touch-none overflow-hidden rounded-[var(--radius-panel)] border border-rule bg-sunken outline-offset-2 select-none ${placing ? "cursor-crosshair" : "cursor-grab"}`}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerUp}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onKeyDown={keyDown}
      >
        {fit > 0 ? (
          <div
            className="absolute"
            data-testid="map-picture"
            style={{
              left,
              top,
              width: baseW,
              height: baseH,
              transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.zoom)})`,
              transformOrigin: "0 0",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- a private, authenticated file */}
            <img
              src={src}
              alt={altText || title}
              draggable={false}
              className="pointer-events-none block h-full w-full"
            />
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
              viewBox={`0 0 ${String(W)} ${String(H)}`}
              preserveAspectRatio="none"
            >
              {features
                .filter((f) => f.kind === "region")
                .map((feature) => (
                  <polygon
                    key={feature.id}
                    points={feature.points.map(point).join(" ")}
                    fill={colourOf(feature)}
                    fillOpacity={0.22}
                    stroke={colourOf(feature)}
                    strokeWidth={feature.id === selectedId ? 4 : 2}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
              {features.map((feature) => {
                const at =
                  feature.kind === "marker" ? feature.points[0] : labelPoint(feature.points);
                if (!at) return null;
                const selected = feature.id === selectedId;
                return (
                  <g key={feature.id}>
                    {feature.kind === "marker" ? (
                      <circle
                        cx={at.x * W}
                        cy={at.y * H}
                        r={(selected ? 9 : 7) * unit}
                        fill={colourOf(feature)}
                        stroke="var(--paper)"
                        strokeWidth={selected ? 3 : 2}
                        vectorEffect="non-scaling-stroke"
                      />
                    ) : null}
                    <text
                      x={at.x * W + (feature.kind === "marker" ? 11 * unit : 0)}
                      y={at.y * H + 4 * unit}
                      textAnchor={feature.kind === "marker" ? "start" : "middle"}
                      fontSize={13 * unit}
                      fontWeight={selected ? 700 : 500}
                      fill="var(--ink)"
                      stroke="var(--paper)"
                      strokeWidth={3 * unit}
                      paintOrder="stroke"
                    >
                      {feature.label}
                    </text>
                  </g>
                );
              })}
              {draft.length > 0 ? (
                <g>
                  <polyline
                    points={draft.map(point).join(" ")}
                    fill="var(--accent)"
                    fillOpacity={draft.length > 2 ? 0.15 : 0}
                    stroke="var(--accent)"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    vectorEffect="non-scaling-stroke"
                  />
                  {draft.map((p, i) => (
                    <circle
                      key={`${String(i)}-${String(p.x)}`}
                      cx={p.x * W}
                      cy={p.y * H}
                      r={4 * unit}
                      fill="var(--accent)"
                    />
                  ))}
                </g>
              ) : null}
            </svg>
          </div>
        ) : null}
        {placing ? (
          <Crosshair
            aria-hidden
            size={28}
            className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 text-accent opacity-80"
          />
        ) : null}
      </div>
    </div>
  );
}
