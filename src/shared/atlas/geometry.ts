// Map geometry (P14-04, ADR-129). Points are fractions of the map image: x from the left edge
// (0) to the right (1), y from the top (0) to the bottom (1). They don't depend on how large
// the image is shown or how far it is zoomed, so a marker never drifts.

export const MAX_REGION_POINTS = 200;
export const MAX_LAYERS = 50;
export const MAX_FEATURES = 1000;

export type FeatureKind = "marker" | "region";

export interface MapPoint {
  x: number;
  y: number;
}

/** Twice the signed area of a polygon (shoelace); 0 when its points are all on one line. */
export function doubleArea(points: readonly MapPoint[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a && b) sum += a.x * b.y - b.x * a.y;
  }
  return sum;
}

/** Why these points can't make a feature of this kind, or null when they can. */
export function pointsProblem(kind: FeatureKind, points: readonly MapPoint[]): string | null {
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
      return "Every point needs a position.";
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1)
      return "Every point must be on the map.";
  }
  if (kind === "marker") return points.length === 1 ? null : "A marker is one point.";
  if (points.length < 3) return "A region needs at least 3 points.";
  if (points.length > MAX_REGION_POINTS)
    return `A region can have at most ${String(MAX_REGION_POINTS)} points.`;
  // Points so close together or so nearly in line that the region has no area at all.
  if (Math.abs(doubleArea(points)) < 1e-9) return "A region's points can't all lie on one line.";
  return null;
}

/** Where a point is shown on an image of this size, in its pixels. */
export function toPixels(point: MapPoint, width: number, height: number): MapPoint {
  return { x: point.x * width, y: point.y * height };
}

/** The point (fractions of the image) at these image pixels, kept on the map. */
export function fromPixels(x: number, y: number, width: number, height: number): MapPoint {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return { x: clamp(x / width), y: clamp(y / height) };
}

/** The centre of a region's points (or the marker itself): where its label goes. */
export function labelPoint(points: readonly MapPoint[]): MapPoint {
  if (points.length === 0) return { x: 0.5, y: 0.5 };
  const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const y = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  return { x, y };
}
