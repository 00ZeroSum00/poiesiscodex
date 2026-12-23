import {
  TYPE_GLYPH,
  glyphDrop,
  glyphScale,
  shapePath,
  type LineStyle,
} from "@/features/graph/graph-marks.tsx";
import {
  FEW,
  NAME_SCALE,
  RADIUS,
  UNIT,
  buildLines,
  lineThinning,
  nodeRadius,
  shortName,
  type Line,
} from "@/features/graph/graph-lines.ts";
import {
  distanceToCurve,
  fitCamera,
  reveal,
  toScreen,
  toWorld,
  zoomAt,
  type Camera,
} from "@/shared/graph/camera.ts";
import {
  layoutGraph,
  type GraphNodeDto,
  type GraphView,
  type Point,
} from "@/shared/graph/graph.ts";
import { GraphSimulation, type SimulationLink } from "@/shared/graph/simulation.ts";
import { CODEX_TYPES, type CodexType } from "@/shared/schemas/codex.ts";

// The moving picture of World → Graph (P17-06, EXN-014, ADR-139). React owns the data and the
// controls; this class owns the canvas, the simulation, the camera and the pointer. It draws
// only while something moves. The buttons that keyboards and screen readers use lie over the
// canvas (`layer`), one per entry, and follow the drawing.

/** Up to this many entries the buttons follow every frame; above, they follow at rest. */
const FOLLOW_LIMIT = 150;
/** Above this many lines, they are drawn plainly while they move (30 frames a second). */
const PLAIN_LIMIT = 800;
const DOUBLE_TAP_MS = 300;

/** Where entries are and which were placed by hand; outlives the canvas (List ↔ Graph). */
export interface GraphMemory {
  positions: Map<string, Point>;
  pinned: Set<string>;
}

export interface StageHandlers {
  onFocus: (id: string | null) => void;
  onOpen: (id: string) => void;
  onPair: (a: string, b: string) => void;
  onTip: (tip: { x: number; y: number; text: string } | null) => void;
  /** An entry was dropped somewhere, or (null) let go: keep that (P18-03). */
  onPlace: (id: string, at: Point | null) => void;
}

/** What a saved image is made from (graph-picture.ts). */
export interface StagePicture {
  view: GraphView;
  lines: Line[];
  /** Where each entry is, in pixels at 100 %. */
  at: Map<string, Point>;
  camera: Camera;
  size: { width: number; height: number };
  emphasised: ReadonlySet<CodexType>;
  colour: (token: string) => string;
  font: string;
}

type Target = { node: GraphNodeDto } | { line: Line } | null;

export class GraphStage {
  private readonly box: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly layer: HTMLElement;
  private readonly zoomText: HTMLElement;
  private readonly memory: GraphMemory;
  private readonly handlers: StageHandlers;
  private readonly context: CanvasRenderingContext2D | null;
  private readonly abort = new AbortController();
  private readonly watcher: ResizeObserver;
  private readonly themes: MutationObserver;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly glyphs = new Map(CODEX_TYPES.map((t) => [t, new Path2D(TYPE_GLYPH[t])]));
  private view: GraphView = { nodes: [], edges: [], together: [], togetherMatched: 0 };
  private lines: Line[] = [];
  private neighbours = new Map<string, Set<string>>();
  private sim = new GraphSimulation(new Map(), []);
  private signature = "";
  private emphasised: ReadonlySet<CodexType> = new Set();
  private focusId: string | null = null;
  private hover: Target = null;
  private camera: Camera = { x: 0, y: 0, scale: 1 };
  private autoFit = true;
  private size = { width: 0, height: 0 };
  private colours = new Map<string, string>();
  private font = "sans-serif";
  private frame = 0;
  private lastTick = 0;
  private readonly pointers = new Map<string, Point>();
  private press: { target: Target; at: Point; moved: boolean; touch: boolean } | null = null;
  private pendingOpen: { id: string; timer: number } | null = null;

  constructor(
    box: HTMLElement,
    canvas: HTMLCanvasElement,
    layer: HTMLElement,
    zoomText: HTMLElement,
    memory: GraphMemory,
    handlers: StageHandlers,
  ) {
    this.box = box;
    this.canvas = canvas;
    this.layer = layer;
    this.zoomText = zoomText;
    this.memory = memory;
    this.handlers = handlers;
    this.context = canvas.getContext("2d");
    const { signal } = this.abort;
    this.watcher = new ResizeObserver(() => {
      this.resize();
    });
    this.watcher.observe(box);
    const recolour = () => {
      this.colours.clear();
      this.draw();
    };
    this.themes = new MutationObserver(recolour);
    this.themes.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    window
      .matchMedia("(prefers-color-scheme: dark)")
      .addEventListener("change", recolour, { signal });
    box.addEventListener("pointerdown", this.down, { signal });
    box.addEventListener("pointermove", this.move, { signal });
    box.addEventListener("pointerup", this.up, { signal });
    box.addEventListener("pointercancel", this.cancel, { signal });
    box.addEventListener(
      "pointerleave",
      () => {
        this.setHover(null);
      },
      { signal },
    );
    box.addEventListener("wheel", this.wheel, { signal, passive: false });
    // Focus moving to a button outside the frame would scroll the frame; the camera moves instead.
    box.addEventListener(
      "scroll",
      () => {
        box.scrollTop = 0;
        box.scrollLeft = 0;
      },
      { signal },
    );
    this.resize();
  }

  destroy(): void {
    this.abort.abort();
    this.watcher.disconnect();
    this.themes.disconnect();
    cancelAnimationFrame(this.frame);
    if (this.pendingOpen) window.clearTimeout(this.pendingOpen.timer);
    this.remember();
  }

  // ----- What React tells the stage ---------------------------------------------------------

  setView(view: GraphView): void {
    this.view = view;
    this.lines = buildLines(view);
    this.neighbours = new Map(view.nodes.map((n) => [n.id, new Set<string>()]));
    for (const { a, b } of this.lines) {
      this.neighbours.get(a.id)?.add(b.id);
      this.neighbours.get(b.id)?.add(a.id);
    }
    this.setHover(null);
    // A change that joins nothing new (a renamed entry, a saved description) moves nothing.
    const signature = JSON.stringify([
      view.nodes.map((n) => n.id).sort(),
      view.edges.map((e) => [e.sourceId, e.targetId]),
      view.together.map((t) => [t.sourceId, t.targetId, t.scenes]),
    ]);
    if (signature !== this.signature) {
      this.signature = signature;
      this.remember();
      this.start();
    }
    this.placeButtons();
    this.wake();
  }

  setEmphasis(types: ReadonlySet<CodexType>): void {
    this.emphasised = types;
    this.draw();
  }

  setFocus(id: string | null, bringIntoView: boolean): void {
    this.focusId = id;
    const p = id ? this.world(id) : null;
    if (p && bringIntoView) {
      const next = reveal(this.camera, p, this.size);
      if (next.x !== this.camera.x || next.y !== this.camera.y) {
        this.autoFit = false;
        this.setCamera(next);
      }
    }
    this.draw();
  }

  zoom(factor: number, at: Point = { x: this.size.width / 2, y: this.size.height / 2 }): void {
    this.autoFit = false;
    this.setCamera(zoomAt(this.camera, factor, at));
  }

  pan(dx: number, dy: number): void {
    this.autoFit = false;
    this.setCamera({ ...this.camera, x: this.camera.x + dx, y: this.camera.y + dy });
  }

  fit(): void {
    this.autoFit = true;
    this.wake();
  }

  /** Takes over the kept places: pins what the server has, lets go of what it no longer has. */
  setPlaces(places: ReadonlyMap<string, Point>): void {
    const { positions, pinned } = this.memory;
    let changed = false;
    // An entry in the author's hand stays there; where it is dropped is kept next.
    const target = this.press?.target;
    const held = target && "node" in target ? target.node.id : null;
    for (const id of [...pinned]) {
      if (places.has(id) || id === held) continue;
      pinned.delete(id);
      this.sim.release(id);
      changed = true;
    }
    for (const [id, at] of places) {
      if (id === held) continue;
      const now = positions.get(id);
      if (pinned.has(id) && now && now.x === at.x && now.y === at.y) continue;
      positions.set(id, at);
      pinned.add(id);
      this.sim.pin(id, at);
      changed = true;
    }
    if (!changed || this.sim.ids.length === 0) return;
    this.sim.warm(0.35);
    this.wake();
  }

  picture(): StagePicture {
    const at = new Map<string, Point>();
    for (const node of this.view.nodes) {
      const p = this.world(node.id);
      if (p) at.set(node.id, p);
    }
    this.colour("var(--ink)");
    return {
      view: this.view,
      lines: this.lines,
      at,
      camera: this.camera,
      size: this.size,
      emphasised: this.emphasised,
      colour: (token) => this.colour(token),
      font: this.font,
    };
  }

  /** Back to the starting layout, with every entry placed by hand let go. */
  reset(): void {
    this.memory.positions.clear();
    this.memory.pinned.clear();
    this.autoFit = true;
    this.start();
    this.wake();
  }

  positions(): Map<string, Point> {
    return this.sim.positions();
  }

  // ----- Motion ------------------------------------------------------------------------------

  private remember(): void {
    for (const [id, p] of this.sim.positions()) this.memory.positions.set(id, p);
  }

  private start(): void {
    const { positions: known, pinned } = this.memory;
    const start = new Map<string, Point>();
    const fresh = this.view.nodes.filter((n) => !known.has(n.id));
    // Nothing drawn yet: only places kept from an earlier visit are known.
    const opening = this.view.nodes.every((n) => !known.has(n.id) || pinned.has(n.id));
    if (fresh.length > 0) {
      const layout = layoutGraph(
        this.view.nodes.map((n) => n.id),
        this.view.edges,
      );
      for (const node of fresh) {
        // A newcomer to a picture already drawn starts beside an entry it is linked to.
        const beside = opening
          ? undefined
          : [...(this.neighbours.get(node.id) ?? [])]
              .map((id) => known.get(id))
              .find((p) => p !== undefined);
        const seed = layout.positions.get(node.id) ?? { x: 0, y: 0 };
        start.set(node.id, beside ? { x: beside.x + 0.5, y: beside.y + 0.3 } : seed);
      }
    }
    for (const node of this.view.nodes) {
      const p = known.get(node.id);
      if (p) start.set(node.id, p);
    }
    const links: SimulationLink[] = [
      ...this.view.edges.map((e) => ({ a: e.sourceId, b: e.targetId, weight: 1 })),
      ...this.view.together.map((t) => ({
        a: t.sourceId,
        b: t.targetId,
        weight: Math.min(0.8, 0.25 + 0.1 * t.scenes),
      })),
    ];
    this.sim = new GraphSimulation(start, links);
    for (const id of pinned) {
      const p = start.get(id);
      if (p) this.sim.pin(id, p);
    }
    this.sim.warm(opening ? 0.6 : 0.35);
  }

  private wake(): void {
    if (this.calm.matches && this.press === null) this.sim.settle();
    this.box.dataset.settled = "false";
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.frame = 0;
    // Where drawing is slow, each frame covers more of the motion: it takes the same time.
    const steps = Math.min(4, Math.max(1, Math.round((now - this.lastTick) / 17)));
    this.lastTick = now;
    const still = this.calm.matches;
    for (let i = 0; i < steps && this.sim.moving && !still; i++) this.sim.step();
    let travelling = false;
    if (this.autoFit && this.size.width > 0) {
      const goal = fitCamera(this.worldPoints(), this.size);
      const c = this.camera;
      const near =
        Math.abs(goal.x - c.x) < 0.5 &&
        Math.abs(goal.y - c.y) < 0.5 &&
        Math.abs(goal.scale / c.scale - 1) < 0.002;
      travelling = !near && !still;
      const k = travelling ? 0.22 : 1;
      this.camera = {
        x: c.x + (goal.x - c.x) * k,
        y: c.y + (goal.y - c.y) * k,
        scale: c.scale + (goal.scale - c.scale) * k,
      };
    }
    const running = (this.sim.moving && !still) || travelling;
    if (running) this.frame = requestAnimationFrame(this.tick);
    // Moving a thousand buttons costs more than the drawing: in a large graph they catch up at
    // rest, and until then must not catch the pointer.
    const lagging =
      this.view.nodes.length > FOLLOW_LIMIT && (running || this.press?.moved === true);
    this.layer.style.pointerEvents = lagging ? "none" : "";
    if (!lagging) this.placeButtons();
    this.showCamera(!lagging);
    this.paint(running && this.lines.length > PLAIN_LIMIT);
    if (!running) this.box.dataset.settled = "true";
  };

  /** Paints once, soon, without waking the simulation. */
  private draw(): void {
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  private setCamera(camera: Camera): void {
    this.camera = camera;
    this.draw();
  }

  private showCamera(buttons: boolean): void {
    const { x, y, scale } = this.camera;
    if (buttons)
      this.layer.style.transform = `translate(${String(x)}px, ${String(y)}px) scale(${String(scale)})`;
    this.zoomText.textContent = `${String(Math.round(scale * 100))}%`;
  }

  private placeButtons(): void {
    for (const el of this.layer.children) {
      if (!(el instanceof HTMLElement)) continue;
      const p = this.world(el.dataset.node ?? "");
      if (p)
        el.style.transform = `translate(${(p.x - RADIUS).toFixed(1)}px, ${(p.y - RADIUS).toFixed(1)}px)`;
    }
  }

  private resize(): void {
    const width = this.box.clientWidth;
    const height = this.box.clientHeight;
    if (width === this.size.width && height === this.size.height) return;
    if (!this.autoFit) {
      // Keep the middle of the picture in the middle when the entry panel opens beside it.
      this.camera = {
        ...this.camera,
        x: this.camera.x + (width - this.size.width) / 2,
        y: this.camera.y + (height - this.size.height) / 2,
      };
    }
    this.size = { width, height };
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    this.context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.draw();
  }

  private world(id: string): Point | null {
    const p = this.sim.position(id);
    return p ? { x: p.x * UNIT, y: p.y * UNIT } : null;
  }

  private *worldPoints(): Generator<Point> {
    for (const node of this.view.nodes) {
      const p = this.world(node.id);
      if (p) yield p;
    }
  }

  // ----- Pointer -----------------------------------------------------------------------------

  private local(event: MouseEvent): Point {
    const rect = this.box.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  private radius(node: GraphNodeDto): number {
    return nodeRadius(node.type, this.camera.scale, this.emphasised);
  }

  private targetAt(at: Point, reach: number): Target {
    let best: { node: GraphNodeDto; d: number } | null = null;
    for (const node of this.view.nodes) {
      const w = this.world(node.id);
      if (!w) continue;
      const p = toScreen(this.camera, w);
      const d = Math.hypot(p.x - at.x, p.y - at.y);
      if (d <= this.radius(node) + reach && (!best || d < best.d)) best = { node, d };
    }
    if (best) return { node: best.node };
    let nearest: { line: Line; d: number } | null = null;
    for (const line of this.lines) {
      const g = this.geometry(line);
      if (!g) continue;
      const d = distanceToCurve(at, g.a, g.control, g.b);
      if (d <= reach + 2 && (!nearest || d < nearest.d)) nearest = { line, d };
    }
    return nearest ? { line: nearest.line } : null;
  }

  private setHover(target: Target): void {
    const same =
      (target && "node" in target && this.hover && "node" in this.hover
        ? target.node.id === this.hover.node.id
        : false) ||
      (target && "line" in target && this.hover && "line" in this.hover
        ? target.line === this.hover.line
        : false) ||
      (target === null && this.hover === null);
    if (same) return;
    this.hover = target;
    this.box.style.cursor = target
      ? "node" in target || target.line.pair
        ? "pointer"
        : "default"
      : "grab";
    if (target && "line" in target) {
      const g = this.geometry(target.line);
      if (g)
        this.handlers.onTip({
          x: (g.a.x + 2 * g.control.x + g.b.x) / 4,
          y: (g.a.y + 2 * g.control.y + g.b.y) / 4,
          text: target.line.tip,
        });
    } else this.handlers.onTip(null);
    this.draw();
  }

  private readonly down = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const at = this.local(event);
    this.pointers.set(String(event.pointerId), at);
    this.box.setPointerCapture(event.pointerId);
    if (this.pointers.size > 1) {
      // A second finger: pinch and pan, not a tap or a node drag.
      this.drop(this.press);
      this.press = null;
      return;
    }
    const touch = event.pointerType === "touch";
    this.press = { target: this.targetAt(at, touch ? 12 : 5), at, moved: false, touch };
  };

  private readonly move = (event: PointerEvent): void => {
    const at = this.local(event);
    const key = String(event.pointerId);
    const before = this.pointers.get(key);
    if (!before) {
      if (event.pointerType !== "touch") this.setHover(this.targetAt(at, 5));
      return;
    }
    if (this.pointers.size === 2) {
      const other = [...this.pointers].find(([k]) => k !== key)?.[1];
      this.pointers.set(key, at);
      if (!other) return;
      const spread = (p: Point) => Math.max(1, Math.hypot(p.x - other.x, p.y - other.y));
      const middle = { x: (at.x + other.x) / 2, y: (at.y + other.y) / 2 };
      this.pan((at.x - before.x) / 2, (at.y - before.y) / 2);
      this.zoom(spread(at) / spread(before), middle);
      return;
    }
    const press = this.press;
    if (!press) {
      this.pointers.set(key, at);
      return;
    }
    if (!press.moved) {
      if (Math.hypot(at.x - press.at.x, at.y - press.at.y) < (press.touch ? 9 : 4)) return;
      press.moved = true;
      this.setHover(null);
      if (press.target && "node" in press.target) this.sim.hold(press.target.node.id);
    }
    this.pointers.set(key, at);
    if (press.target && "node" in press.target) {
      const w = toWorld(this.camera, at);
      this.autoFit = false;
      this.sim.pin(press.target.node.id, { x: w.x / UNIT, y: w.y / UNIT });
      this.memory.pinned.add(press.target.node.id);
      this.sim.warm(0.25);
      this.box.style.cursor = "grabbing";
      this.wake();
    } else {
      this.box.style.cursor = "grabbing";
      this.pan(at.x - before.x, at.y - before.y);
    }
  };

  private readonly up = (event: PointerEvent): void => {
    this.pointers.delete(String(event.pointerId));
    const press = this.press;
    this.press = null;
    if (!press) return;
    this.box.style.cursor = "grab";
    if (press.moved) {
      this.drop(press);
      return;
    }
    const target = press.target;
    if (target === null) this.handlers.onFocus(null);
    else if ("line" in target) {
      if (target.line.pair) this.handlers.onPair(target.line.a.id, target.line.b.id);
      else if (press.touch) this.setHover(target);
    } else this.tap(target.node.id);
  };

  private readonly cancel = (event: PointerEvent): void => {
    this.pointers.delete(String(event.pointerId));
    const press = this.press;
    this.press = null;
    this.drop(press);
  };

  /** Lets go of a dragged entry (it stays pinned) and lets the rest come to rest. */
  private drop(press: { target: Target; moved: boolean } | null): void {
    this.sim.hold(null);
    if (press?.moved && press.target && "node" in press.target) {
      const { id } = press.target.node;
      const at = this.sim.position(id);
      if (at) {
        this.memory.positions.set(id, at);
        this.handlers.onPlace(id, at);
      }
    }
    this.wake();
  }

  private tap(id: string): void {
    const pending = this.pendingOpen;
    if (pending) {
      window.clearTimeout(pending.timer);
      this.pendingOpen = null;
      if (pending.id === id) {
        // Double-click: let a placed entry go again.
        this.sim.release(id);
        this.memory.pinned.delete(id);
        this.handlers.onPlace(id, null);
        this.sim.warm(0.35);
        this.wake();
        return;
      }
    }
    this.handlers.onFocus(id);
    if (!this.sim.isPinned(id)) {
      this.handlers.onOpen(id);
      return;
    }
    // A placed entry waits a moment: a second click releases it instead of opening it.
    this.pendingOpen = {
      id,
      timer: window.setTimeout(() => {
        this.pendingOpen = null;
        this.handlers.onOpen(id);
      }, DOUBLE_TAP_MS),
    };
  }

  private readonly wheel = (event: WheelEvent): void => {
    event.preventDefault();
    const lines = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const delta = Math.max(-240, Math.min(240, event.deltaY * lines));
    this.zoom(Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.0016)), this.local(event));
  };

  // ----- Drawing -----------------------------------------------------------------------------

  /** A design token ("var(--x)") as a colour the canvas understands, for the current theme. */
  private colour(token: string): string {
    let value = this.colours.get(token);
    if (value === undefined) {
      const style = getComputedStyle(this.box);
      this.font = style.fontFamily;
      value = style.getPropertyValue(token.replace(/^var\(|\)$/g, "")).trim() || "#888888";
      this.colours.set(token, value);
    }
    return value;
  }

  private geometry(line: Line): { a: Point; b: Point; control: Point } | null {
    const wa = this.world(line.a.id);
    const wb = this.world(line.b.id);
    if (!wa || !wb) return null;
    const a = toScreen(this.camera, wa);
    const b = toScreen(this.camera, wb);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    const bend = line.bend * Math.min(1, this.camera.scale);
    return {
      a,
      b,
      control: { x: (a.x + b.x) / 2 - (dy / len) * bend, y: (a.y + b.y) / 2 + (dx / len) * bend },
    };
  }

  /** `plain`: a large graph on the move leaves out dashes, arrowheads and outlines. */
  private paint(plain: boolean): void {
    const c = this.context;
    if (!c || this.size.width === 0) return;
    const { width, height } = this.size;
    const surface = this.colour("var(--surface)");
    const ink = this.colour("var(--ink)");
    const accent = this.colour("var(--accent)");
    const hovered = this.hover && "node" in this.hover ? this.hover.node.id : null;
    const hoveredLine = this.hover && "line" in this.hover ? this.hover.line : null;
    const active = hovered ?? this.focusId;
    const near = active ? this.neighbours.get(active) : undefined;
    const nodeLit = (id: string) => !active || id === active || near?.has(id) === true;
    const lineLit = (line: Line) =>
      line === hoveredLine || !active || line.a.id === active || line.b.id === active;
    c.clearRect(0, 0, width, height);
    c.lineCap = "butt";
    c.lineJoin = "round";

    // Lines of one look are drawn in one stroke: thousands stay smooth.
    const batches = new Map<string, { style: LineStyle; alpha: number; path: Path2D }>();
    const heads: { colour: string; alpha: number; tip: Point; from: Point }[] = [];
    const labels: { at: Point; text: string }[] = [];
    const thin = lineThinning(this.camera.scale);
    for (const line of this.lines) {
      const g = this.geometry(line);
      if (!g) continue;
      const { a, b, control } = g;
      if (
        Math.max(a.x, b.x) < -40 ||
        Math.max(a.y, b.y) < -40 ||
        Math.min(a.x, b.x) > width + 40 ||
        Math.min(a.y, b.y) > height + 40
      )
        continue;
      const lit = lineLit(line);
      const w = plain ? 1 : line.style.width * thin + (line === hoveredLine ? 1.5 : 0);
      const alpha = lit ? (line.pair && !active && line !== hoveredLine ? 0.75 : 1) : 0.12;
      const dash = plain ? "" : line.style.dash.join();
      const key = `${line.style.stroke}|${w.toFixed(2)}|${dash}|${String(alpha)}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = { style: { ...line.style, width: w }, alpha, path: new Path2D() };
        batches.set(key, batch);
      }
      if (plain) {
        batch.path.moveTo(a.x, a.y);
        batch.path.lineTo(b.x, b.y);
        continue;
      }
      // Stop at each shape's edge (a little further where an arrowhead sits).
      const trim = (p: Point, by: number): Point => {
        const vx = control.x - p.x;
        const vy = control.y - p.y;
        const l = Math.sqrt(vx * vx + vy * vy) || 1;
        const t = Math.min(by, l);
        return { x: p.x + (vx / l) * t, y: p.y + (vy / l) * t };
      };
      const start = trim(a, this.radius(line.a) + 2);
      const head = line.arrow && this.camera.scale > 0.3;
      const tip = trim(b, this.radius(line.b) + 3);
      const end = head ? trim(b, this.radius(line.b) + 9) : tip;
      batch.path.moveTo(start.x, start.y);
      if (line.bend === 0) batch.path.lineTo(end.x, end.y);
      else batch.path.quadraticCurveTo(control.x, control.y, end.x, end.y);
      if (head) heads.push({ colour: line.style.stroke, alpha, tip, from: control });
      if (active && lit && (near?.size ?? 0) <= 24)
        labels.push({
          at: { x: (a.x + 2 * control.x + b.x) / 4, y: (a.y + 2 * control.y + b.y) / 4 },
          text: line.label,
        });
    }
    for (const { style, alpha, path } of batches.values()) {
      c.globalAlpha = alpha;
      c.strokeStyle = this.colour(style.stroke);
      c.lineWidth = style.width;
      c.setLineDash(plain ? [] : style.dash);
      c.stroke(path);
    }
    c.setLineDash([]);
    for (const { colour, alpha, tip, from } of heads) {
      const dx = tip.x - from.x;
      const dy = tip.y - from.y;
      const l = Math.sqrt(dx * dx + dy * dy) || 1;
      const ux = dx / l;
      const uy = dy / l;
      c.globalAlpha = alpha;
      c.fillStyle = this.colour(colour);
      c.beginPath();
      c.moveTo(tip.x, tip.y);
      c.lineTo(tip.x - ux * 9 - uy * 4.5, tip.y - uy * 9 + ux * 4.5);
      c.lineTo(tip.x - ux * 9 + uy * 4.5, tip.y - uy * 9 - ux * 4.5);
      c.closePath();
      c.fill();
    }

    // Entries: ordinary ones first, then the emphasised, then the active one on top.
    const rank = (n: GraphNodeDto) => (n.id === active ? 2 : this.emphasised.has(n.type) ? 1 : 0);
    const shapes = new Map<string, Path2D>();
    const names: { node: GraphNodeDto; at: Point; r: number; alpha: number; bold: boolean }[] = [];
    const few = this.view.nodes.length <= FEW;
    for (const level of [0, 1, 2]) {
      for (const node of this.view.nodes) {
        if (rank(node) !== level) continue;
        const w = this.world(node.id);
        if (!w) continue;
        const p = toScreen(this.camera, w);
        if (p.x < -120 || p.y < -60 || p.x > width + 120 || p.y > height + 60) continue;
        const r = this.radius(node);
        const lit = nodeLit(node.id);
        const key = `${node.type}|${r.toFixed(1)}`;
        let shape = shapes.get(key);
        if (!shape) {
          shape = new Path2D(shapePath(node.type, r));
          shapes.set(key, shape);
        }
        c.save();
        c.translate(p.x, p.y);
        c.globalAlpha = 1;
        // The ring of page colour keeps overlapping shapes apart, and hides lines behind them.
        if (!plain) {
          c.strokeStyle = surface;
          c.lineWidth = 3;
          c.stroke(shape);
        }
        if (!lit) {
          c.fillStyle = surface;
          c.fill(shape);
        }
        c.globalAlpha = lit ? 1 : 0.2;
        c.fillStyle = this.colour(`var(--type-${node.type})`);
        c.fill(shape);
        if (r >= 8) {
          const k = (r * glyphScale(node.type)) / 24;
          const glyph = this.glyphs.get(node.type);
          c.save();
          c.translate(-12 * k, -12 * k + glyphDrop(node.type) * r);
          c.scale(k, k);
          c.strokeStyle = surface;
          c.lineWidth = 2.4;
          c.lineCap = "round";
          if (glyph) c.stroke(glyph);
          c.restore();
        }
        if (this.sim.isPinned(node.id)) {
          // Placed by hand: a small dot at the corner.
          c.beginPath();
          c.arc(r * 0.95, -r * 0.95, Math.max(2.5, r * 0.24), 0, 2 * Math.PI);
          c.fillStyle = ink;
          c.fill();
          c.strokeStyle = surface;
          c.lineWidth = 1.5;
          c.stroke();
        }
        if (node.id === this.focusId) {
          c.globalAlpha = 1;
          c.beginPath();
          c.arc(0, 0, r * 1.25 + 5, 0, 2 * Math.PI);
          c.strokeStyle = accent;
          c.lineWidth = 3;
          c.stroke();
        }
        c.restore();
        const wanted =
          few ||
          this.camera.scale >= NAME_SCALE ||
          this.emphasised.has(node.type) ||
          (active !== null && lit);
        if (wanted) names.push({ node, at: p, r, alpha: lit ? 1 : 0.25, bold: node.id === active });
      }
    }
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.strokeStyle = surface;
    c.lineWidth = 3.5;
    c.globalAlpha = 1;
    c.font = `11px ${this.font}`;
    c.fillStyle = this.colour("var(--ink-muted)");
    for (const { at, text } of labels) {
      c.strokeText(text, at.x, at.y);
      c.fillText(text, at.x, at.y);
    }
    for (const { node, at, r, alpha, bold } of names) {
      c.font = `${bold ? "600 13" : this.emphasised.has(node.type) ? "600 12" : "12"}px ${this.font}`;
      c.globalAlpha = alpha;
      c.fillStyle = ink;
      const y = at.y + r + (node.id === this.focusId ? 18 : 12);
      c.strokeText(shortName(node.name), at.x, y);
      c.fillText(shortName(node.name), at.x, y);
    }
    c.globalAlpha = 1;
  }
}
