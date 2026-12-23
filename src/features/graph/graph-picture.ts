import {
  FEW,
  NAME_SCALE,
  RADIUS,
  lineThinning,
  nodeRadius,
  shortName,
} from "@/features/graph/graph-lines.ts";
import {
  TYPE_GLYPH,
  glyphDrop,
  glyphScale,
  legendLines,
  shapePath,
} from "@/features/graph/graph-marks.tsx";
import type { StagePicture } from "@/features/graph/graph-stage.ts";
import { toScreen, type Camera } from "@/shared/graph/camera.ts";
import type { Point } from "@/shared/graph/graph.ts";
import { CODEX_TYPES, CODEX_TYPE_PLURAL, type CodexType } from "@/shared/schemas/codex.ts";

// World → Graph → Save as image (P18-03, ADR-143). The picture is written as SVG, with the
// legend under it, in the colours on screen; the PNG is that SVG drawn on a canvas, so both
// look the same. What is only about using the graph (selection, dimming, pins) is left out.

export type PictureArea = "whole" | "view";

export interface PictureOptions {
  area: PictureArea;
  title: string;
  /** CSS put into the picture (its font), or "". */
  css: string;
  /** Width in pixels of a text in the legend's font. */
  measure: (text: string) => number;
}

export interface GraphPicture {
  svg: string;
  width: number;
  height: number;
}

const MARGIN = 28;
/** Room around the outermost entries for their names (at most 22 letters, centred). */
const NAMES = 84;
const MIN_WIDTH = 480;
const ROW = 24;

const escape = (text: string) =>
  text
    // Characters XML does not allow at all.
    // eslint-disable-next-line no-control-regex -- they are what is removed
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const n = (value: number) => String(Math.round(value * 100) / 100);

export function graphPicture(source: StagePicture, options: PictureOptions): GraphPicture {
  const { view, lines, at, emphasised, colour } = source;
  const surface = colour("var(--surface)");
  const ink = colour("var(--ink)");
  const muted = colour("var(--ink-muted)");

  let camera: Camera = source.camera;
  let { width, height } = source.size;
  if (options.area === "whole") {
    const points = [...at.values()];
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const low = (list: number[]) => list.reduce((a, b) => Math.min(a, b), Infinity);
    const high = (list: number[]) => list.reduce((a, b) => Math.max(a, b), -Infinity);
    const span = points.length > 0 ? high(xs) - low(xs) : 0;
    width = Math.ceil(Math.max(MIN_WIDTH, span + 2 * NAMES));
    height = Math.ceil((points.length > 0 ? high(ys) - low(ys) : 0) + 2 * (MARGIN + RADIUS * 2));
    camera =
      points.length > 0
        ? {
            scale: 1,
            x: width / 2 - (low(xs) + high(xs)) / 2,
            y: height / 2 - (low(ys) + high(ys)) / 2,
          }
        : { scale: 1, x: 0, y: 0 };
  }
  const { scale } = camera;
  const place = (id: string): Point | null => {
    const p = at.get(id);
    return p ? toScreen(camera, p) : null;
  };
  const radius = (type: CodexType) => nodeRadius(type, scale, emphasised);
  const seen = (p: Point) =>
    options.area === "whole" || (p.x > -120 && p.y > -60 && p.x < width + 120 && p.y < height + 60);

  const strokes: string[] = [];
  const heads: string[] = [];
  const thin = lineThinning(scale);
  for (const line of lines) {
    const a = place(line.a.id);
    const b = place(line.b.id);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy) || 1;
    const bend = line.bend * Math.min(1, scale);
    const control = {
      x: (a.x + b.x) / 2 - (dy / length) * bend,
      y: (a.y + b.y) / 2 + (dx / length) * bend,
    };
    const trim = (p: Point, by: number): Point => {
      const vx = control.x - p.x;
      const vy = control.y - p.y;
      const l = Math.hypot(vx, vy) || 1;
      const t = Math.min(by, l);
      return { x: p.x + (vx / l) * t, y: p.y + (vy / l) * t };
    };
    const head = line.arrow && scale > 0.3;
    const start = trim(a, radius(line.a.type) + 2);
    const end = trim(b, radius(line.b.type) + (head ? 9 : 3));
    const stroke = colour(line.style.stroke);
    const opacity = line.pair ? ` stroke-opacity="0.75"` : "";
    const dash =
      line.style.dash.length > 0 ? ` stroke-dasharray="${line.style.dash.join(" ")}"` : "";
    const curve =
      line.bend === 0
        ? `L${n(end.x)},${n(end.y)}`
        : `Q${n(control.x)},${n(control.y)} ${n(end.x)},${n(end.y)}`;
    strokes.push(
      `<path d="M${n(start.x)},${n(start.y)}${curve}" stroke="${stroke}" stroke-width="${n(line.style.width * thin)}"${dash}${opacity}/>`,
    );
    if (head) {
      const tip = trim(b, radius(line.b.type) + 3);
      const l = Math.hypot(tip.x - control.x, tip.y - control.y) || 1;
      const ux = (tip.x - control.x) / l;
      const uy = (tip.y - control.y) / l;
      heads.push(
        `<path d="M${n(tip.x)},${n(tip.y)}L${n(tip.x - ux * 9 - uy * 4.5)},${n(tip.y - uy * 9 + ux * 4.5)}L${n(tip.x - ux * 9 + uy * 4.5)},${n(tip.y - uy * 9 - ux * 4.5)}Z" fill="${stroke}"/>`,
      );
    }
  }

  const mark = (type: CodexType, p: Point, r: number, glyph: boolean) => {
    const k = (r * glyphScale(type)) / 24;
    return (
      `<g transform="translate(${n(p.x)},${n(p.y)})">` +
      `<path d="${shapePath(type, r)}" fill="${colour(`var(--type-${type})`)}" stroke="${surface}" stroke-width="3" paint-order="stroke"/>` +
      (glyph
        ? `<path d="${TYPE_GLYPH[type]}" transform="translate(${n(-12 * k)},${n(-12 * k + glyphDrop(type) * r)}) scale(${String(Math.round(k * 10_000) / 10_000)})" fill="none" stroke="${surface}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`
        : "") +
      `</g>`
    );
  };
  const shapes: string[] = [];
  const names: string[] = [];
  const allNames = options.area === "whole" || view.nodes.length <= FEW || scale >= NAME_SCALE;
  const ordered = [...view.nodes].sort(
    (a, b) => Number(emphasised.has(a.type)) - Number(emphasised.has(b.type)),
  );
  for (const node of ordered) {
    const p = place(node.id);
    if (!p || !seen(p)) continue;
    const r = radius(node.type);
    shapes.push(mark(node.type, p, r, r >= 8));
    const strong = emphasised.has(node.type);
    if (allNames || strong)
      names.push(
        `<text x="${n(p.x)}" y="${n(p.y + r + 12)}"${strong ? ` font-weight="600"` : ""}>${escape(shortName(node.name))}</text>`,
      );
  }

  // The legend, in rows as wide as the picture.
  const keys: { width: number; draw: (x: number, y: number) => string }[] = [];
  const present = new Set(view.nodes.map((node) => node.type));
  for (const type of CODEX_TYPES) {
    if (!present.has(type)) continue;
    const label = CODEX_TYPE_PLURAL[type];
    keys.push({
      width: 24 + options.measure(label),
      draw: (x, y) =>
        `${mark(type, { x: x + 9, y }, 8, true)}<text x="${n(x + 24)}" y="${n(y)}">${escape(label)}</text>`,
    });
  }
  for (const { label, style } of legendLines(view)) {
    keys.push({
      width: 44 + options.measure(label),
      draw: (x, y) => {
        const stroke = colour(style.stroke);
        return (
          `<path d="M${n(x)},${n(y)}H${n(x + (style.arrow ? 30 : 37))}" fill="none" stroke="${stroke}" stroke-width="${n(style.width)}"${style.dash.length > 0 ? ` stroke-dasharray="${style.dash.join(" ")}"` : ""}/>` +
          (style.arrow
            ? `<path d="M${n(x + 30)},${n(y - 4)}L${n(x + 37)},${n(y)}L${n(x + 30)},${n(y + 4)}Z" fill="${stroke}"/>`
            : "") +
          `<text x="${n(x + 44)}" y="${n(y)}">${escape(label)}</text>`
        );
      },
    });
  }
  // A key wider than a small view makes the whole image wider rather than being cut off.
  const total = Math.ceil(Math.max(width, ...keys.map((key) => key.width + 2 * MARGIN)));
  const left = (total - width) / 2;
  const legend: string[] = [];
  let x = MARGIN;
  let y = height + 26;
  for (const key of keys) {
    if (x > MARGIN && x + key.width > total - MARGIN) {
      x = MARGIN;
      y += ROW;
    }
    legend.push(key.draw(x, y));
    x += key.width + 22;
  }
  const totalHeight = Math.ceil(keys.length > 0 ? y + 24 : height);

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${String(total)}" height="${String(totalHeight)}" viewBox="0 0 ${String(total)} ${String(totalHeight)}" role="img">` +
    `<title>${escape(options.title)}</title>` +
    `<defs>${options.css ? `<style>${options.css}</style>` : ""}<clipPath id="frame"><rect width="${n(width)}" height="${n(height)}"/></clipPath></defs>` +
    `<rect width="100%" height="100%" fill="${surface}"/>` +
    `<g font-family="${escape(source.font)}" font-size="12" text-anchor="middle" dominant-baseline="central">` +
    `<g transform="translate(${n(left)},0)" clip-path="url(#frame)">` +
    `<g fill="none" stroke-linejoin="round">${strokes.join("")}</g>${heads.join("")}${shapes.join("")}` +
    `<g fill="${ink}" stroke="${surface}" stroke-width="3.5" stroke-linejoin="round" paint-order="stroke">${names.join("")}</g>` +
    `</g>` +
    (legend.length > 0
      ? `<path d="M${String(MARGIN)},${n(height + 2)}H${String(total - MARGIN)}" stroke="${colour("var(--rule)")}"/><g fill="${muted}" text-anchor="start">${legend.join("")}</g>`
      : "") +
    `</g></svg>`;
  return { svg, width: total, height: totalHeight };
}

/** Browsers refuse canvases much larger than this. */
const MAX_PIXELS = 16_000_000;
const MAX_SIDE = 8000;

/** How many times larger than the SVG the PNG is drawn: sharp, but never too large to make. */
export function pngScale(width: number, height: number): number {
  return Math.min(2, Math.sqrt(MAX_PIXELS / (width * height)), MAX_SIDE / Math.max(width, height));
}
