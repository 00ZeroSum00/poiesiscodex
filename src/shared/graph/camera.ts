import type { Point } from "@/shared/graph/graph.ts";

// Pan and zoom for the graph (P17-06): plain arithmetic, tested without a browser.
// screen = world × scale + offset.

export interface Camera {
  x: number;
  y: number;
  scale: number;
}

export interface Size {
  width: number;
  height: number;
}

export const MIN_SCALE = 0.05;
export const MAX_SCALE = 4;
/** Fitting a handful of entries does not blow them up beyond this. */
const MAX_FIT = 1.25;

export const toScreen = (c: Camera, p: Point): Point => ({
  x: p.x * c.scale + c.x,
  y: p.y * c.scale + c.y,
});

export const toWorld = (c: Camera, p: Point): Point => ({
  x: (p.x - c.x) / c.scale,
  y: (p.y - c.y) / c.scale,
});

/** Zooms by a factor while the point under `at` (screen) stays where it is. */
export function zoomAt(c: Camera, factor: number, at: Point): Camera {
  const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, c.scale * factor));
  const world = toWorld(c, at);
  return { scale, x: at.x - world.x * scale, y: at.y - world.y * scale };
}

/** The camera that shows every point, with room for names around the edge. */
export function fitCamera(points: Iterable<Point>, size: Size, padding = 48): Camera {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (minX > maxX) return { x: size.width / 2, y: size.height / 2, scale: 1 };
  const room = (length: number) => Math.max(1, length - 2 * padding);
  const scale = Math.max(
    MIN_SCALE,
    Math.min(
      MAX_FIT,
      room(size.width) / Math.max(1, maxX - minX),
      room(size.height) / Math.max(1, maxY - minY),
    ),
  );
  return {
    scale,
    x: size.width / 2 - ((minX + maxX) / 2) * scale,
    y: size.height / 2 - ((minY + maxY) / 2) * scale,
  };
}

/** Moves the camera only as far as needed to bring a point inside the frame. */
export function reveal(c: Camera, world: Point, size: Size, margin = 48): Camera {
  const p = toScreen(c, world);
  const shift = (value: number, length: number) => {
    const m = Math.min(margin, length / 2);
    return value < m ? m - value : value > length - m ? length - m - value : 0;
  };
  return { ...c, x: c.x + shift(p.x, size.width), y: c.y + shift(p.y, size.height) };
}

/** Distance from a point to the quadratic curve a line is drawn with. */
export function distanceToCurve(p: Point, a: Point, control: Point, b: Point): number {
  let best = Infinity;
  let px = a.x;
  let py = a.y;
  const straight =
    Math.abs(control.x - (a.x + b.x) / 2) + Math.abs(control.y - (a.y + b.y) / 2) < 0.5;
  const parts = straight ? 1 : 10;
  for (let i = 1; i <= parts; i++) {
    const t = i / parts;
    const u = 1 - t;
    const qx = u * u * a.x + 2 * u * t * control.x + t * t * b.x;
    const qy = u * u * a.y + 2 * u * t * control.y + t * t * b.y;
    const vx = qx - px;
    const vy = qy - py;
    const l2 = vx * vx + vy * vy;
    const s = l2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - px) * vx + (p.y - py) * vy) / l2));
    best = Math.min(best, Math.hypot(p.x - px - s * vx, p.y - py - s * vy));
    px = qx;
    py = qy;
  }
  return best;
}
