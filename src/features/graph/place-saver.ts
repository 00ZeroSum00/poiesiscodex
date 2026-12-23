import { MAX_PLACE, type GraphPlaceDto, type Point } from "@/shared/graph/graph.ts";

// Keeps the places entries are dropped at (P18-03, ADR-143). One request per entry at a time;
// while one is on its way only the newest place waits, so a quick second drag never overtakes
// the first or meets its own version.

export interface PlaceSaverPort {
  /** Returns the new version (0 when no place is kept). Throws when it couldn't be saved. */
  put: (entryId: string, at: Point | null, expectedVersion: number) => Promise<number>;
  /** The place changed elsewhere since it was read. */
  isConflict: (error: unknown) => boolean;
  onConflict: (entryId: string) => void;
  onError: (entryId: string, error: unknown) => void;
}

const inside = (n: number) => Math.min(MAX_PLACE, Math.max(-MAX_PLACE, n));

export class PlaceSaver {
  private readonly port: PlaceSaverPort;
  private readonly versions = new Map<string, number>();
  private readonly waiting = new Map<string, Point | null>();
  private readonly busy = new Map<string, Promise<void>>();

  constructor(port: PlaceSaverPort) {
    this.port = port;
  }

  /** What the server has now. Entries still being saved keep their own version. */
  load(places: readonly GraphPlaceDto[]): void {
    const seen = new Set(places.map((p) => p.entryId));
    for (const id of [...this.versions.keys()])
      if (!seen.has(id) && !this.busy.has(id)) this.versions.delete(id);
    for (const place of places)
      if (!this.busy.has(place.entryId)) this.versions.set(place.entryId, place.version);
  }

  /** Entries whose newest place isn't on the server yet. */
  get unsaved(): ReadonlySet<string> {
    return new Set(this.busy.keys());
  }

  save(entryId: string, at: Point | null): void {
    this.waiting.set(entryId, at && { x: inside(at.x), y: inside(at.y) });
    if (!this.busy.has(entryId)) this.busy.set(entryId, this.run(entryId));
  }

  /** Resolves when nothing is on its way any more. */
  async idle(): Promise<void> {
    while (this.busy.size > 0) await Promise.all(this.busy.values());
  }

  /** After Reset layout: nothing is kept. */
  cleared(): void {
    this.versions.clear();
  }

  private async run(entryId: string): Promise<void> {
    // Leave `save` first, so `busy` is set before this can finish.
    await Promise.resolve();
    try {
      for (;;) {
        const at = this.waiting.get(entryId);
        if (at === undefined) return;
        this.waiting.delete(entryId);
        const version = await this.port.put(entryId, at, this.versions.get(entryId) ?? 0);
        if (version === 0) this.versions.delete(entryId);
        else this.versions.set(entryId, version);
      }
    } catch (error) {
      this.waiting.delete(entryId);
      this.busy.delete(entryId);
      if (this.port.isConflict(error)) this.port.onConflict(entryId);
      else this.port.onError(entryId, error);
    } finally {
      this.busy.delete(entryId);
    }
  }
}
