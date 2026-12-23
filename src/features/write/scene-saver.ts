import type { Draft, DraftStore } from "@/features/write/drafts.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import type { SaveContentRequest, SaveResultDto } from "@/shared/schemas/manuscript.ts";

// Autosave for one scene (MAN-018, ADR-050, ADR-052). Framework-free so it can be tested
// without a browser.
//
//   edit ──► draft on this device (after DRAFT_DELAY) ──► send (after a pause in typing,
//   or at most MAX_WAIT after the first unsaved edit) ──► server confirms ──► draft removed
//
// - "Saved" is shown only after the server confirms (DESIGN §6).
// - When a send fails because the network or server is down, the *same* request is sent
//   again (backing off), so a save that was applied but whose answer was lost is recognised
//   by the server instead of turning into a false conflict.
// - A real conflict (someone saved a newer version first) stops autosave until the author
//   chooses; nothing is overwritten silently.

export type SaverStatus =
  "idle" | "dirty" | "saving" | "saved" | "offline" | "conflict" | "error" | "readonly";

export interface SaverState {
  status: SaverStatus;
  /** The server version this tab's text is based on. */
  version: number;
  /** The newer server version, when in conflict. */
  conflictVersion?: number;
  message?: string;
}

export type SendFailure =
  | { kind: "conflict"; currentVersion: number }
  | { kind: "network" }
  | { kind: "readonly"; message: string }
  | { kind: "rejected"; message: string };

export interface SaverDeps {
  sceneId: string;
  novelId: string;
  clientId: string;
  drafts: DraftStore;
  /** Sends one save. Throws a SendFailure-shaped error via `classify`. */
  send: (body: SaveContentRequest) => Promise<SaveResultDto>;
  classify: (error: unknown) => SendFailure;
  onState?: (state: SaverState) => void;
  onSaved?: (result: SaveResultDto) => void;
  now?: () => Date;
  timers?: {
    set: (fn: () => void, ms: number) => unknown;
    clear: (handle: unknown) => void;
  };
}

export const DRAFT_DELAY_MS = 250;
export const SAVE_DELAY_MS = 900;
export const MAX_WAIT_MS = 5000;
export const RETRY_MS = [1000, 2000, 5000, 10_000, 30_000] as const;

export class SceneSaver {
  private readonly deps: SaverDeps;
  private readonly timers: NonNullable<SaverDeps["timers"]>;
  private state: SaverState = { status: "idle", version: 0 };
  private getDoc: (() => DocJson) | null = null;
  /** Text kept while no editor is attached (the scene scrolled away or was closed). */
  private detachedDoc: DocJson | null = null;
  /** Counts edits, so a confirmation is matched to exactly the text that was sent. */
  private edits = 0;
  private savedEdits = 0;
  private firstUnsavedAt: number | null = null;
  private saveTimer: unknown = null;
  private draftTimer: unknown = null;
  private retryTimer: unknown = null;
  private retries = 0;
  /** The request currently being sent or waiting to be retried. */
  private pending: { body: SaveContentRequest; edits: number } | null = null;
  private running: Promise<void> | null = null;
  private disposed = false;

  constructor(deps: SaverDeps) {
    this.deps = deps;
    this.timers = deps.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      },
    };
  }

  get snapshot(): SaverState {
    return this.state;
  }

  get hasUnsaved(): boolean {
    return this.edits !== this.savedEdits || this.pending !== null;
  }

  /** The newest text, from the editor when attached. */
  currentDoc(): DocJson | null {
    return this.getDoc ? this.getDoc() : this.detachedDoc;
  }

  private set(next: Partial<SaverState>): void {
    const merged: SaverState = { ...this.state, ...next };
    if (next.status !== undefined && next.status !== "conflict") delete merged.conflictVersion;
    if (next.status !== undefined && next.message === undefined) delete merged.message;
    this.state = merged;
    this.deps.onState?.(this.state);
  }

  /** Starts from the server's version (after loading the scene). */
  begin(version: number, readonly = false): void {
    this.set({ status: readonly ? "readonly" : this.hasUnsaved ? "dirty" : "idle", version });
  }

  attach(getDoc: () => DocJson): void {
    this.getDoc = getDoc;
    this.detachedDoc = null;
  }

  /** The editor is going away: keep its last text and save it promptly. */
  detach(): void {
    if (this.getDoc) this.detachedDoc = this.getDoc();
    this.getDoc = null;
    if (this.edits !== this.savedEdits) void this.flush();
  }

  /** Called on every change in the editor. */
  change(): void {
    if (this.disposed || this.state.status === "readonly") return;
    this.edits += 1;
    const now = (this.deps.now ?? (() => new Date()))().getTime();
    this.firstUnsavedAt ??= now;
    if (this.state.status === "saved" || this.state.status === "idle")
      this.set({ status: "dirty" });
    this.scheduleDraft();
    if (this.state.status === "conflict" || this.state.status === "offline") return;
    if (this.saveTimer !== null) this.timers.clear(this.saveTimer);
    const waited = now - this.firstUnsavedAt;
    const delay = Math.max(0, Math.min(SAVE_DELAY_MS, MAX_WAIT_MS - waited));
    this.saveTimer = this.timers.set(() => {
      this.saveTimer = null;
      void this.flush();
    }, delay);
  }

  private scheduleDraft(): void {
    if (this.draftTimer !== null) return;
    this.draftTimer = this.timers.set(() => {
      this.draftTimer = null;
      void this.writeDraft();
    }, DRAFT_DELAY_MS);
  }

  private draftFor(
    doc: DocJson,
    baseVersion = this.state.version,
    clientId = this.deps.clientId,
  ): Draft {
    return {
      sceneId: this.deps.sceneId,
      novelId: this.deps.novelId,
      doc,
      baseVersion,
      clientId,
      updatedAt: (this.deps.now ?? (() => new Date()))().toISOString(),
    };
  }

  /** Writes the newest text to this device now. */
  async writeDraft(): Promise<void> {
    if (this.draftTimer !== null) {
      this.timers.clear(this.draftTimer);
      this.draftTimer = null;
    }
    if (this.edits === this.savedEdits && this.pending === null) return;
    const doc = this.currentDoc();
    if (!doc) return;
    // While a request is waiting to be retried, the draft keeps that request's base and
    // tab, so a later visit can resend it and be recognised as the same save.
    const base = this.pending ? this.pending.body.expectedVersion : this.state.version;
    const client = this.pending ? this.pending.body.clientId : this.deps.clientId;
    await this.deps.drafts.put(this.draftFor(doc, base, client)).catch(() => undefined);
  }

  /** Saves now (if anything is unsaved). Resolves when this attempt has finished. */
  flush(): Promise<void> {
    if (this.saveTimer !== null) {
      this.timers.clear(this.saveTimer);
      this.saveTimer = null;
    }
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async run(): Promise<void> {
    while (!this.disposed) {
      const status = this.state.status;
      if (status === "conflict" || status === "readonly") return;
      if (!this.pending) {
        if (this.edits === this.savedEdits) return;
        const doc = this.currentDoc();
        if (!doc) return;
        this.pending = {
          edits: this.edits,
          body: {
            expectedVersion: this.state.version,
            clientId: this.deps.clientId,
            schemaVersion: 1,
            doc,
          },
        };
      }
      const { body, edits } = this.pending;
      await this.writeDraft();
      this.set({ status: "saving" });
      let result: SaveResultDto;
      try {
        result = await this.deps.send(body);
      } catch (error) {
        const failure = this.deps.classify(error);
        if (failure.kind === "network") {
          this.set({ status: "offline" });
          this.scheduleRetry();
          return;
        }
        this.pending = null;
        if (failure.kind === "conflict") {
          this.set({ status: "conflict", conflictVersion: failure.currentVersion });
        } else if (failure.kind === "readonly") {
          this.set({ status: "readonly", message: failure.message });
        } else {
          this.set({ status: "error", message: failure.message });
        }
        return;
      }
      this.retries = 0;
      this.pending = null;
      this.savedEdits = Math.max(this.savedEdits, edits);
      this.state = { ...this.state, version: result.version };
      this.deps.onSaved?.(result);
      if (this.edits === this.savedEdits) {
        this.firstUnsavedAt = null;
        await this.deps.drafts.delete(this.deps.sceneId).catch(() => undefined);
        // An edit may have arrived while the draft was being removed.
        if (this.edits === this.savedEdits) {
          this.set({ status: "saved" });
          return;
        }
      }
      // More edits arrived while saving: keep their draft current and go round again.
      this.set({ status: "dirty" });
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const delay = RETRY_MS[Math.min(this.retries, RETRY_MS.length - 1)] ?? 30_000;
    this.retries += 1;
    this.retryTimer = this.timers.set(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
  }

  /** Try again now (the "Retry" button, or the browser coming back online). */
  retryNow(): Promise<void> {
    if (this.retryTimer !== null) {
      this.timers.clear(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.state.status === "error") this.set({ status: "dirty" });
    return this.flush();
  }

  /**
   * Sends a draft found on this device, exactly as it was stored (same base version and
   * tab), so a save that was applied before the browser died is recognised by the server.
   */
  async recover(draft: Draft): Promise<"saved" | "conflict" | "offline" | "failed"> {
    this.edits += 1;
    this.detachedDoc ??= draft.doc;
    this.pending = {
      edits: this.edits,
      body: {
        expectedVersion: draft.baseVersion,
        clientId: draft.clientId,
        schemaVersion: 1,
        doc: draft.doc,
      },
    };
    await this.flush();
    const status: SaverStatus = this.state.status;
    if (status === "saved" || status === "dirty") return "saved";
    if (status === "conflict") return "conflict";
    if (status === "offline") return "offline";
    return "failed";
  }

  /**
   * Conflict resolved by keeping this tab's text: the caller has already kept the other
   * version as a revision; save on top of `serverVersion`.
   */
  async overwrite(serverVersion: number): Promise<void> {
    this.pending = null;
    this.state = { ...this.state, version: serverVersion, status: "dirty" };
    if (this.edits === this.savedEdits) this.edits += 1;
    await this.flush();
  }

  /** Conflict resolved by taking the server's text: drop this tab's unsaved edits. */
  async discard(serverVersion: number): Promise<void> {
    this.pending = null;
    this.savedEdits = this.edits;
    this.firstUnsavedAt = null;
    if (this.saveTimer !== null) this.timers.clear(this.saveTimer);
    if (this.retryTimer !== null) this.timers.clear(this.retryTimer);
    this.saveTimer = null;
    this.retryTimer = null;
    await this.deps.drafts.delete(this.deps.sceneId).catch(() => undefined);
    this.set({ status: "idle", version: serverVersion });
  }

  /** The server has a newer version saved by another tab while this one has no edits. */
  adopt(serverVersion: number): void {
    if (this.hasUnsaved) {
      if (serverVersion > this.state.version) {
        this.set({ status: "conflict", conflictVersion: serverVersion });
      }
      return;
    }
    this.set({ version: serverVersion });
  }

  dispose(): void {
    this.disposed = true;
    for (const handle of [this.saveTimer, this.draftTimer, this.retryTimer]) {
      if (handle !== null) this.timers.clear(handle);
    }
  }
}
