import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ENTRY_TEXT_DELAY_MS,
  EntrySaver,
  entryDraftKey,
  type EntryPatch,
} from "@/features/codex/entry-saver.ts";
import { memoryDraftStore, type DraftStore } from "@/features/write/drafts.ts";
import type { EntryDto } from "@/shared/schemas/codex.ts";

// Unsaved changes of a Codex entry survive leaving it, a lost connection and a closed
// browser, and never overwrite a newer version (ADR-151).

const ID = "e1";
const doc = (text: string) => ({
  type: "doc" as const,
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

let stored: EntryDto;
let up: boolean;
let loseAnswer: boolean;
let requests: EntryPatch[];
let drafts: DraftStore;

function send({ expectedVersion, ...patch }: EntryPatch & { expectedVersion: number }) {
  if (!up) return Promise.reject(new Error("network"));
  requests.push(patch);
  if (expectedVersion !== stored.version) return Promise.reject(new Error("conflict"));
  if (patch.name === "refused") return Promise.reject(new Error("rejected"));
  stored = {
    ...stored,
    ...(patch as Partial<EntryDto>),
    fields: { ...stored.fields, ...patch.fields },
    version: stored.version + 1,
  };
  if (loseAnswer) {
    loseAnswer = false;
    return Promise.reject(new Error("network"));
  }
  return Promise.resolve(stored);
}

function make() {
  return new EntrySaver({
    id: ID,
    novelId: "n1",
    clientId: "c1",
    drafts,
    load: () => (up ? Promise.resolve(stored) : Promise.reject(new Error("network"))),
    send,
    classify: (error) => {
      const message = (error as Error).message;
      return message === "conflict"
        ? { kind: "conflict", currentVersion: stored.version }
        : message === "rejected"
          ? { kind: "rejected", message: "Not allowed." }
          : { kind: "network" };
    },
    onSaved: () => undefined,
    onState: () => undefined,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  stored = {
    id: ID,
    version: 1,
    name: "Mira",
    category: "",
    description: doc("Old"),
    fields: { a: 1 },
    deletedAt: null,
  } as unknown as EntryDto;
  up = true;
  loseAnswer = false;
  requests = [];
  drafts = memoryDraftStore();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("EntrySaver", () => {
  it("sends text after a pause and then removes the copy on this device", async () => {
    const saver = make();
    await saver.open(false);
    saver.save({ description: doc("New") }, { delay: true });
    await vi.advanceTimersByTimeAsync(300);
    expect((await drafts.get(entryDraftKey(ID)))?.patch).toEqual({ description: doc("New") });
    expect(requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(ENTRY_TEXT_DELAY_MS);
    expect(stored.description).toEqual(doc("New"));
    expect(saver.snapshot.state).toBe("saved");
    expect(await drafts.get(entryDraftKey(ID))).toBeUndefined();
  });

  it("keeps every change made while the server is down, shows them, and sends them later", async () => {
    const saver = make();
    await saver.open(false);
    up = false;
    saver.save({ description: doc("New") });
    await vi.advanceTimersByTimeAsync(10);
    saver.save({ fields: { b: 2 } });
    saver.save({ fields: { c: 3 } });
    await vi.advanceTimersByTimeAsync(300);
    expect(saver.snapshot.state).toBe("offline");
    // Left and opened again, still without a server.
    await expect(saver.open(false)).resolves.toBe("opened");
    expect(saver.snapshot.entry).toMatchObject({
      description: doc("New"),
      fields: { a: 1, b: 2, c: 3 },
    });
    up = true;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(saver.hasUnsaved).toBe(false);
    expect(stored).toMatchObject({ description: doc("New"), fields: { a: 1, b: 2, c: 3 } });
  });

  it("recovers changes after the browser was closed", async () => {
    const first = make();
    await first.open(false);
    up = false;
    first.save({ name: "Mira Vale" });
    await vi.advanceTimersByTimeAsync(10);
    // The browser is closed here: a new page has a new saver and the same device.
    const kept = await drafts.get(entryDraftKey(ID));
    if (!kept) throw new Error("no draft");
    up = true;
    const second = make();
    await expect(second.open(false)).resolves.toBe("recovered");
    expect(stored.name).toBe("Mira Vale");
  });

  it("recognises a save whose answer was lost", async () => {
    const saver = make();
    await saver.open(false);
    loseAnswer = true;
    saver.save({ name: "Mira Vale" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(saver.snapshot.state).toBe("saved");
    expect(stored).toMatchObject({ name: "Mira Vale", version: 2 });
  });

  it("stops at a newer version and keeps both until the author chooses", async () => {
    const saver = make();
    await saver.open(false);
    stored = { ...stored, name: "Changed elsewhere", version: 5 };
    saver.save({ name: "Mine" });
    await vi.advanceTimersByTimeAsync(10);
    expect(saver.snapshot).toMatchObject({ state: "conflict", entry: { name: "Mine" } });
    saver.save({ category: "Crew" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(stored).toMatchObject({ name: "Changed elsewhere", version: 5, category: "" });
    expect((await drafts.get(entryDraftKey(ID)))?.patch).toMatchObject({ name: "Mine" });
    await saver.reload();
    expect(saver.snapshot).toMatchObject({ state: "idle", entry: { name: "Changed elsewhere" } });
    expect(await drafts.get(entryDraftKey(ID))).toBeUndefined();
  });

  it("doesn't write a recovered change over a newer entry", async () => {
    const first = make();
    await first.open(false);
    up = false;
    first.save({ name: "Mine" });
    await vi.advanceTimersByTimeAsync(10);
    up = true;
    stored = { ...stored, name: "Newer", version: 3 };
    const second = make();
    await second.open(false);
    expect(second.snapshot).toMatchObject({ state: "conflict", entry: { name: "Mine" } });
    expect(stored.name).toBe("Newer");
  });

  it("drops a value the server refuses and says so", async () => {
    const saver = make();
    await saver.open(false);
    saver.save({ name: "refused" });
    await vi.advanceTimersByTimeAsync(10);
    expect(saver.snapshot).toMatchObject({
      state: "error",
      message: "Not allowed.",
      entry: { name: "Mira" },
    });
    expect(saver.hasUnsaved).toBe(false);
  });
});
