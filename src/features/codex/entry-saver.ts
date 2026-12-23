import type { Draft, DraftStore } from "@/features/write/drafts.ts";
import { RETRY_MS, type SendFailure } from "@/features/write/scene-saver.ts";
import { EMPTY_DOC } from "@/shared/editor/schema.ts";
import type { EntryDto, EntryUpdate } from "@/shared/schemas/codex.ts";

// Saving one Codex entry (ADR-151). Changes are queued and sent one request at a time with
// the version they were based on; text is sent after a short pause. Until the server confirms
// a change it is also kept on this device, so leaving the entry, losing the connection or
// closing the browser loses nothing. A version conflict stops saving until the author loads
// the newer version; nothing is written over it. Framework-free, so it can be tested alone.

export type EntrySaveState = "idle" | "saving" | "saved" | "offline" | "error" | "conflict";
export type EntryPatch = Omit<EntryUpdate, "expectedVersion">;

export interface EntrySnapshot {
  /** The entry with the changes that aren't confirmed yet. */
  entry: EntryDto | null;
  state: EntrySaveState;
  message: string | null;
  /** Counts loads: fields and editors start again from `entry` when it changes. */
  loads: number;
}

export interface EntrySaverDeps {
  id: string;
  novelId: string;
  clientId: string;
  drafts: Pick<DraftStore, "get" | "put" | "delete">;
  load: () => Promise<EntryDto>;
  send: (patch: EntryPatch & { expectedVersion: number }) => Promise<EntryDto>;
  classify: (error: unknown) => SendFailure;
  onSaved: () => void;
  onState: () => void;
}

export const ENTRY_TEXT_DELAY_MS = 900;
const DRAFT_DELAY_MS = 250;
export const entryDraftKey = (id: string) => `entry:${id}`;

export function mergePatches(a: EntryPatch, b: EntryPatch): EntryPatch {
  // Values of custom fields are changed one by one; the rest is replaced whole.
  const fields = a.fields || b.fields ? { fields: { ...a.fields, ...b.fields } } : {};
  return { ...a, ...b, ...fields };
}

const isEmpty = (patch: EntryPatch) => Object.keys(patch).length === 0;

export function withPatch(entry: EntryDto, patch: EntryPatch): EntryDto {
  const { fields, ...rest } = patch;
  return {
    ...entry,
    ...(rest as Partial<EntryDto>),
    ...(fields ? { fields: { ...entry.fields, ...fields } } : {}),
  };
}

const text = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );

/** True when the server's entry already has every changed value (its answer got lost). */
function alreadyApplied(entry: EntryDto, patch: EntryPatch): boolean {
  return text(withPatch(entry, patch)) === text(entry);
}

export class EntrySaver {
  private readonly deps: EntrySaverDeps;
  private base: EntryDto | null = null;
  private sending: EntryPatch = {};
  private pending: EntryPatch = {};
  private state: EntrySaveState = "idle";
  private message: string | null = null;
  private loads = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private running: Promise<void> | null = null;
  private listeners = new Set<() => void>();
  snapshot: EntrySnapshot = { entry: null, state: "idle", message: null, loads: 0 };

  constructor(deps: EntrySaverDeps) {
    this.deps = deps;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private get unsent(): EntryPatch {
    return mergePatches(this.sending, this.pending);
  }

  get hasUnsaved(): boolean {
    return !isEmpty(this.unsent);
  }

  private publish(state: EntrySaveState = this.state, message: string | null = null): void {
    this.state = state;
    this.message = message;
    this.snapshot = {
      entry: this.base ? withPatch(this.base, this.unsent) : null,
      state,
      message,
      loads: this.loads,
    };
    for (const listener of this.listeners) listener();
    this.deps.onState();
  }

  /**
   * Reads the entry when it is opened. Changes still waiting from an earlier visit are shown
   * without asking the server again; changes kept on this device are sent.
   */
  async open(locked: boolean): Promise<"recovered" | "opened"> {
    if (this.base && this.hasUnsaved) {
      this.loads += 1;
      this.publish(this.state, this.message);
      return "opened";
    }
    const loaded = await this.deps.load();
    // Something may have been typed while a second look at an open entry was loading.
    if (!isEmpty(this.unsent)) return "opened";
    this.base = loaded;
    this.loads += 1;
    const draft =
      locked || loaded.deletedAt
        ? undefined
        : await this.deps.drafts.get(entryDraftKey(this.deps.id)).catch(() => undefined);
    const kept = draft?.patch;
    if (!draft || !kept || isEmpty(kept)) {
      this.publish("idle");
      return "opened";
    }
    if (alreadyApplied(loaded, kept)) {
      await this.deps.drafts.delete(entryDraftKey(this.deps.id)).catch(() => undefined);
      this.publish("idle");
      return "opened";
    }
    this.pending = kept;
    if (draft.baseVersion !== loaded.version) {
      this.publish(
        "conflict",
        "This entry was changed after your last visit. Changes you made here that weren’t saved are shown.",
      );
      return "opened";
    }
    this.publish("saving");
    await this.flush();
    return this.hasUnsaved ? "opened" : "recovered";
  }

  save(patch: EntryPatch, options: { delay?: boolean } = {}): void {
    this.pending = mergePatches(this.pending, patch);
    this.draftTimer ??= setTimeout(() => void this.writeDraft(), DRAFT_DELAY_MS);
    if (this.state === "conflict") {
      this.publish("conflict", this.message);
      return;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.publish(this.state === "offline" ? "offline" : "saving", this.message);
    if (options.delay) this.timer = setTimeout(() => void this.flush(), ENTRY_TEXT_DELAY_MS);
    else void this.flush();
  }

  /** Keeps what isn't confirmed on this device. */
  async writeDraft(): Promise<void> {
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = null;
    if (!this.base || !this.hasUnsaved) return;
    const draft: Draft = {
      sceneId: entryDraftKey(this.deps.id),
      novelId: this.deps.novelId,
      doc: EMPTY_DOC,
      patch: this.unsent,
      baseVersion: this.base.version,
      clientId: this.deps.clientId,
      updatedAt: new Date().toISOString(),
    };
    await this.deps.drafts.put(draft).catch(() => undefined);
  }

  /** Sends what is waiting now. Resolves when this attempt has finished. */
  flush(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    while (this.base && this.state !== "conflict" && !isEmpty(this.pending)) {
      this.sending = this.pending;
      this.pending = {};
      this.publish("saving");
      await this.writeDraft();
      let next: EntryDto;
      try {
        next = await this.deps.send({ expectedVersion: this.base.version, ...this.sending });
      } catch (error) {
        if (!(await this.failed(error))) return;
        continue;
      }
      await this.confirmed(next);
    }
  }

  private async confirmed(next: EntryDto): Promise<void> {
    this.base = next;
    this.sending = {};
    this.retries = 0;
    if (isEmpty(this.pending)) {
      await this.deps.drafts.delete(entryDraftKey(this.deps.id)).catch(() => undefined);
    }
    // A change may have arrived while the copy on this device was being removed.
    if (isEmpty(this.pending)) this.publish("saved");
    else await this.writeDraft();
    this.deps.onSaved();
  }

  /** Puts the change back. True when it turned out to be saved after all. */
  private async failed(error: unknown): Promise<boolean> {
    const failure = this.deps.classify(error);
    if (failure.kind === "conflict") {
      const current = await this.deps.load().catch(() => null);
      if (current && alreadyApplied(current, this.sending)) {
        await this.confirmed(current);
        return true;
      }
    }
    this.pending = this.unsent;
    this.sending = {};
    if (failure.kind === "network") {
      this.publish("offline");
      const delay = RETRY_MS[Math.min(this.retries, RETRY_MS.length - 1)] ?? 30_000;
      this.retries += 1;
      this.retryTimer ??= setTimeout(() => {
        this.retryTimer = null;
        void this.flush();
      }, delay);
    } else if (failure.kind === "conflict") {
      this.publish("conflict", "This entry was changed in another tab or window.");
    } else {
      // The server refused the value: it would be refused again.
      this.pending = {};
      await this.deps.drafts.delete(entryDraftKey(this.deps.id)).catch(() => undefined);
      this.publish("error", failure.message);
    }
    return false;
  }

  /** Try again now (the browser is online again). */
  retryNow(): Promise<void> {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    return this.flush();
  }

  /** The entry as another request returned it (lifecycle, scope, picture, restore). */
  adopt(entry: EntryDto): void {
    this.base = entry;
    this.publish(this.state, this.message);
  }

  /** The author chose the server's version: what wasn't saved is dropped. */
  async reload(): Promise<void> {
    this.pending = {};
    this.sending = {};
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.deps.drafts.delete(entryDraftKey(this.deps.id)).catch(() => undefined);
    this.base = await this.deps.load();
    this.loads += 1;
    this.publish("idle");
  }
}
