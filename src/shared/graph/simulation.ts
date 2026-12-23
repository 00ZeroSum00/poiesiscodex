import type { Point } from "@/shared/graph/graph.ts";

// The graph's live motion (P17-06, EXN-014, ADR-139): a small in-house force simulation with
// no dependency (ADR-131). Links pull like springs, entries push each other apart, a light
// pull keeps everything near the middle. It starts from the deterministic layout, cools down
// in a fixed number of steps and uses no randomness, so the same graph always settles into the
// same picture. Units are layout units (a link's resting length is about 1).

export interface SimulationLink {
  a: string;
  b: string;
  /** Pull relative to a relation (1); appear-together links pull less. */
  weight: number;
}

const COOLING = 0.055;
const COLD = 0.001;
const FRICTION = 0.6;
const PUSH = 0.07;
const CENTRE = 0.05;
/** Nearer than this, two shapes would touch. */
const TOUCH = 0.45;

export class GraphSimulation {
  readonly ids: readonly string[];
  readonly x: Float64Array;
  readonly y: Float64Array;
  private readonly vx: Float64Array;
  private readonly vy: Float64Array;
  private readonly index: Map<string, number>;
  private readonly pinned = new Set<number>();
  private readonly from: Int32Array;
  private readonly to: Int32Array;
  private readonly pull: Float64Array;
  private readonly share: Float64Array;
  private held: number | null = null;
  private heat = 0;

  constructor(start: ReadonlyMap<string, Point>, links: readonly SimulationLink[]) {
    this.ids = [...start.keys()].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0));
    const n = this.ids.length;
    this.index = new Map(this.ids.map((id, i) => [id, i]));
    this.x = new Float64Array(n);
    this.y = new Float64Array(n);
    this.vx = new Float64Array(n);
    this.vy = new Float64Array(n);
    this.ids.forEach((id, i) => {
      const p = start.get(id);
      this.x[i] = p?.x ?? 0;
      this.y[i] = p?.y ?? 0;
    });
    // Several links between the same two entries pull once, as hard as the strongest.
    const joined = new Map<string, { i: number; j: number; weight: number }>();
    for (const link of links) {
      const a = this.index.get(link.a);
      const b = this.index.get(link.b);
      if (a === undefined || b === undefined || a === b) continue;
      const i = Math.min(a, b);
      const j = Math.max(a, b);
      const key = `${String(i)}:${String(j)}`;
      const known = joined.get(key);
      if (known) known.weight = Math.max(known.weight, link.weight);
      else joined.set(key, { i, j, weight: link.weight });
    }
    const list = [...joined.values()].sort((p, q) => p.i - q.i || p.j - q.j);
    const degree = new Float64Array(n);
    for (const { i, j } of list) {
      degree[i] = (degree[i] ?? 0) + 1;
      degree[j] = (degree[j] ?? 0) + 1;
    }
    this.from = Int32Array.from(list, (l) => l.i);
    this.to = Int32Array.from(list, (l) => l.j);
    // A busy entry is not torn about by its many links; the less busy end moves more.
    this.pull = Float64Array.from(
      list,
      (l) => l.weight / Math.min(degree[l.i] ?? 1, degree[l.j] ?? 1),
    );
    this.share = Float64Array.from(
      list,
      (l) => (degree[l.i] ?? 1) / ((degree[l.i] ?? 1) + (degree[l.j] ?? 1)),
    );
  }

  get moving(): boolean {
    return this.heat > COLD || this.held !== null;
  }

  /** Sets things moving (again); a drag uses a gentler heat than a new picture. */
  warm(heat = 0.6): void {
    this.heat = Math.max(this.heat, heat);
  }

  position(id: string): Point | null {
    const i = this.index.get(id);
    return i === undefined ? null : { x: this.x[i] ?? 0, y: this.y[i] ?? 0 };
  }

  positions(): Map<string, Point> {
    return new Map(this.ids.map((id, i) => [id, { x: this.x[i] ?? 0, y: this.y[i] ?? 0 }]));
  }

  isPinned(id: string): boolean {
    const i = this.index.get(id);
    return i !== undefined && this.pinned.has(i);
  }

  /** Puts an entry somewhere and keeps it there until `release`. */
  pin(id: string, at: Point): void {
    const i = this.index.get(id);
    if (i === undefined) return;
    this.pinned.add(i);
    this.x[i] = at.x;
    this.y[i] = at.y;
    this.vx[i] = 0;
    this.vy[i] = 0;
  }

  release(id: string): void {
    const i = this.index.get(id);
    if (i !== undefined) this.pinned.delete(i);
  }

  /** While an entry is held the others keep adjusting, however long the drag lasts. */
  hold(id: string | null): void {
    this.held = id === null ? null : (this.index.get(id) ?? null);
  }

  step(): void {
    const { x, y, vx, vy, from, to } = this;
    const n = this.ids.length;
    const heat = (this.heat = Math.max(this.heat * (1 - COOLING), this.held === null ? 0 : 0.15));
    for (let k = 0; k < from.length; k++) {
      const i = from[k] as number;
      const j = to[k] as number;
      const dx = (x[j] as number) + (vx[j] as number) - (x[i] as number) - (vx[i] as number);
      const dy = (y[j] as number) + (vy[j] as number) - (y[i] as number) - (vy[i] as number);
      const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
      const f = ((d - 1) / d) * heat * (this.pull[k] as number);
      const toJ = this.share[k] as number;
      vx[j] = (vx[j] as number) - dx * f * toJ;
      vy[j] = (vy[j] as number) - dy * f * toJ;
      vx[i] = (vx[i] as number) + dx * f * (1 - toJ);
      vy[i] = (vy[i] as number) + dy * f * (1 - toJ);
    }
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < n; i++) {
      cx += x[i] as number;
      cy += y[i] as number;
    }
    cx /= n || 1;
    cy /= n || 1;
    for (let i = 0; i < n; i++) {
      const xi = x[i] as number;
      const yi = y[i] as number;
      let fx = (cx - xi) * CENTRE * heat;
      let fy = (cy - yi) * CENTRE * heat;
      for (let j = i + 1; j < n; j++) {
        let dx = xi - (x[j] as number);
        let dy = yi - (y[j] as number);
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-6) {
          // Same spot: part them along a fixed direction.
          dx = 1e-3 * (j - i);
          dy = 1e-3;
          d2 = dx * dx + dy * dy;
        }
        let f = (PUSH * heat) / Math.max(d2, 0.01);
        if (d2 < TOUCH * TOUCH) {
          const d = Math.sqrt(d2);
          f += ((TOUCH - d) / d) * 0.35;
        }
        fx += dx * f;
        fy += dy * f;
        vx[j] = (vx[j] as number) - dx * f;
        vy[j] = (vy[j] as number) - dy * f;
      }
      vx[i] = (vx[i] as number) + fx;
      vy[i] = (vy[i] as number) + fy;
    }
    for (let i = 0; i < n; i++) {
      if (this.pinned.has(i)) {
        vx[i] = 0;
        vy[i] = 0;
        continue;
      }
      vx[i] = (vx[i] as number) * FRICTION;
      vy[i] = (vy[i] as number) * FRICTION;
      x[i] = (x[i] as number) + (vx[i] as number);
      y[i] = (y[i] as number) + (vy[i] as number);
    }
    if (this.heat <= COLD && this.held === null) this.heat = 0;
  }

  /** Runs to rest at once: what readers who prefer reduced motion see. */
  settle(): void {
    for (let guard = 0; this.moving && this.held === null && guard < 1000; guard++) this.step();
  }
}
