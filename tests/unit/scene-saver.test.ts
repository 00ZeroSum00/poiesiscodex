import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryDraftStore, type DraftStore } from "@/features/write/drafts.ts";
import {
  MAX_WAIT_MS,
  SAVE_DELAY_MS,
  SceneSaver,
  type SaverState,
  type SendFailure,
} from "@/features/write/scene-saver.ts";
import type { DocJson } from "@/shared/editor/schema.ts";
import type { SaveContentRequest, SaveResultDto } from "@/shared/schemas/manuscript.ts";

// The autosave engine (MAN-018, ADR-050, ADR-052) against a fake server: the draft is on
// the device before anything is sent, "saved" only after confirmation, lost answers are
// retried with the identical request, and conflicts stop autosave.

const doc = (text: string): DocJson => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

class FakeServer {
  version = 0;
  stored: DocJson | null = null;
  lastClient = "";
  lastHash = "";
  down = false;
  /** Apply the next save but lose its answer (server crash after commit). */
  loseNextAnswer = false;
  requests: SaveContentRequest[] = [];

  send = (body: SaveContentRequest): Promise<SaveResultDto> => {
    this.requests.push(structuredClone(body));
    if (this.down) return Promise.reject(new Error("network"));
    const hash = JSON.stringify(body.doc);
    if (body.expectedVersion !== this.version) {
      if (
        this.version === body.expectedVersion + 1 &&
        this.lastClient === body.clientId &&
        this.lastHash === hash
      ) {
        return Promise.resolve(this.result(true));
      }
      return Promise.reject(Object.assign(new Error("conflict"), { conflict: this.version }));
    }
    this.version += 1;
    this.stored = body.doc;
    this.lastClient = body.clientId;
    this.lastHash = hash;
    if (this.loseNextAnswer) {
      this.loseNextAnswer = false;
      return Promise.reject(new Error("network"));
    }
    return Promise.resolve(this.result(false));
  };

  private result(replayed: boolean): SaveResultDto {
    return {
      sceneId: "s1",
      version: this.version,
      wordCount: 1,
      updatedAt: new Date().toISOString(),
      replayed,
    };
  }
}

function classify(error: unknown): SendFailure {
  const conflict = (error as { conflict?: number }).conflict;
  return conflict === undefined
    ? { kind: "network" }
    : { kind: "conflict", currentVersion: conflict };
}

let server: FakeServer;
let drafts: DraftStore;
let states: SaverState["status"][];
let text: string;

function makeSaver(clientId = "tab-one-0001") {
  const saver = new SceneSaver({
    sceneId: "s1",
    novelId: "n1",
    clientId,
    drafts,
    send: server.send,
    classify,
    onState: (state) => states.push(state.status),
  });
  saver.attach(() => doc(text));
  saver.begin(server.version);
  return saver;
}

async function stored() {
  const draft = await drafts.get("s1");
  if (!draft) throw new Error("no draft stored");
  return draft;
}

async function settle() {
  // Let timers and promise chains run.
  for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers();
  server = new FakeServer();
  drafts = memoryDraftStore();
  states = [];
  text = "";
});
afterEach(() => {
  vi.useRealTimers();
});

describe("SceneSaver", () => {
  it("keeps a draft on the device, saves after a pause and only then removes the draft", async () => {
    const saver = makeSaver();
    text = "Hello";
    saver.change();
    expect(saver.snapshot.status).toBe("dirty");
    await vi.advanceTimersByTimeAsync(300);
    expect((await drafts.get("s1"))?.doc).toEqual(doc("Hello"));
    expect(server.requests).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    await settle();
    expect(server.stored).toEqual(doc("Hello"));
    expect(saver.snapshot).toMatchObject({ status: "saved", version: 1 });
    expect(await drafts.get("s1")).toBeUndefined();
    expect(states).toContain("saving");
  });

  it("saves at least every few seconds while the author keeps typing", async () => {
    const saver = makeSaver();
    for (let elapsed = 0; elapsed < MAX_WAIT_MS + 500; elapsed += 300) {
      text = `typing ${String(elapsed)}`;
      saver.change();
      await vi.advanceTimersByTimeAsync(300);
    }
    await settle();
    expect(server.requests.length).toBeGreaterThanOrEqual(1);
  });

  it("does not report saved when edits arrive during a save; it saves again", async () => {
    const gates: (() => void)[] = [];
    const real = server.send;
    const saver = new SceneSaver({
      sceneId: "s1",
      novelId: "n1",
      clientId: "tab-one-0001",
      drafts,
      send: (body) =>
        new Promise((resolve, reject) => {
          gates.push(() => {
            real(body).then(resolve, reject);
          });
        }),
      classify,
      onState: (state) => states.push(state.status),
    });
    saver.attach(() => doc(text));
    saver.begin(0);
    text = "first";
    saver.change();
    const flushing = saver.flush();
    await settle();
    expect(gates).toHaveLength(1);
    text = "first and second";
    saver.change();
    gates[0]?.();
    await settle();
    // The first save was confirmed, but newer text is pending: not "saved".
    expect(saver.snapshot.status).toBe("saving");
    expect(server.stored).toEqual(doc("first"));
    expect(gates).toHaveLength(2);
    gates[1]?.();
    await flushing;
    expect(server.stored).toEqual(doc("first and second"));
    expect(saver.snapshot).toMatchObject({ status: "saved", version: 2 });
    expect(states.filter((state) => state === "saved")).toHaveLength(1);
  });

  it("retries the identical request after a lost answer, so the server recognises it", async () => {
    const saver = makeSaver();
    text = "Applied but unanswered";
    saver.change();
    server.loseNextAnswer = true;
    await saver.flush();
    expect(saver.snapshot.status).toBe("offline");
    expect(server.version).toBe(1);
    expect((await drafts.get("s1"))?.baseVersion).toBe(0);
    // The author keeps typing while offline: the retry still sends the original request first.
    text = "Applied but unanswered, plus more";
    saver.change();
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(server.requests[1]).toEqual(server.requests[0]);
    // Then the newer text is saved on top.
    await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    await settle();
    expect(server.stored).toEqual(doc("Applied but unanswered, plus more"));
    expect(saver.snapshot).toMatchObject({ status: "saved", version: 2 });
  });

  it("keeps everything on the device while the server is down and catches up when it returns", async () => {
    const saver = makeSaver();
    server.down = true;
    text = "Written offline";
    saver.change();
    await saver.flush();
    expect(saver.snapshot.status).toBe("offline");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(saver.snapshot.status).toBe("offline");
    expect((await drafts.get("s1"))?.doc).toEqual(doc("Written offline"));
    server.down = false;
    await saver.retryNow();
    await settle();
    expect(saver.snapshot.status).toBe("saved");
    expect(server.stored).toEqual(doc("Written offline"));
    expect(await drafts.get("s1")).toBeUndefined();
  });

  it("stops on a conflict without overwriting, and can keep or discard its text", async () => {
    const saver = makeSaver();
    server.version = 4; // another tab saved meanwhile
    text = "Mine";
    saver.change();
    await saver.flush();
    expect(saver.snapshot).toMatchObject({ status: "conflict", conflictVersion: 4 });
    expect(server.stored).toBeNull();
    text = "Mine, still typing";
    saver.change();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(server.requests).toHaveLength(1);
    expect((await drafts.get("s1"))?.doc).toEqual(doc("Mine, still typing"));

    await saver.overwrite(4);
    await settle();
    expect(server.stored).toEqual(doc("Mine, still typing"));
    expect(saver.snapshot).toMatchObject({ status: "saved", version: 5 });

    server.version = 9;
    text = "Another";
    saver.change();
    await saver.flush();
    expect(saver.snapshot.status).toBe("conflict");
    await saver.discard(9);
    expect(saver.snapshot).toMatchObject({ status: "idle", version: 9 });
    expect(saver.hasUnsaved).toBe(false);
    expect(await drafts.get("s1")).toBeUndefined();
  });

  it("recovers a draft left by a closed tab: saves it, or recognises it as already applied", async () => {
    // Case 1: the tab died before sending.
    await drafts.put({
      sceneId: "s1",
      novelId: "n1",
      doc: doc("Unsent"),
      baseVersion: 0,
      clientId: "old-tab-0001",
      updatedAt: "",
    });
    let saver = makeSaver("new-tab-0001");
    expect(await saver.recover(await stored())).toBe("saved");
    expect(server.stored).toEqual(doc("Unsent"));

    // Case 2: the save was applied but the browser died before the answer.
    server = new FakeServer();
    drafts = memoryDraftStore();
    await server.send({
      expectedVersion: 0,
      clientId: "old-tab-0002",
      schemaVersion: 1,
      doc: doc("Applied"),
    });
    await drafts.put({
      sceneId: "s1",
      novelId: "n1",
      doc: doc("Applied"),
      baseVersion: 0,
      clientId: "old-tab-0002",
      updatedAt: "",
    });
    saver = makeSaver("new-tab-0002");
    expect(await saver.recover(await stored())).toBe("saved");
    expect(server.version).toBe(1);
    expect(await drafts.get("s1")).toBeUndefined();

    // Case 3: someone else saved since: a real conflict, the draft is kept.
    server.version = 3;
    await drafts.put({
      sceneId: "s1",
      novelId: "n1",
      doc: doc("Stale"),
      baseVersion: 1,
      clientId: "old-tab-0003",
      updatedAt: "",
    });
    saver = makeSaver("new-tab-0003");
    expect(await saver.recover(await stored())).toBe("conflict");
    expect(await drafts.get("s1")).toBeDefined();
  });

  it("keeps the newest text when its editor goes away and saves it promptly", async () => {
    const saver = makeSaver();
    text = "Scrolled away";
    saver.change();
    saver.detach();
    text = "changed after detach (ignored)";
    await settle();
    expect(server.stored).toEqual(doc("Scrolled away"));
    expect(saver.currentDoc()).toEqual(doc("Scrolled away"));
  });

  it("ignores edits when read only", async () => {
    const saver = makeSaver();
    saver.begin(0, true);
    text = "nope";
    saver.change();
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.requests).toHaveLength(0);
    expect(saver.hasUnsaved).toBe(false);
  });
});
