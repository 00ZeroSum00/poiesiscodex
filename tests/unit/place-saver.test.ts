import { describe, expect, it } from "vitest";
import { PlaceSaver } from "@/features/graph/place-saver.ts";
import { MAX_PLACE, type Point } from "@/shared/graph/graph.ts";

// Saving graph places (P18-03, ADR-143): one request per entry at a time, the newest place
// wins, and versions follow what the server answered.

interface Call {
  entryId: string;
  at: Point | null;
  expected: number;
  answer: (version: number) => void;
  fail: (error: Error) => void;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  const calls: Call[] = [];
  const conflicts: string[] = [];
  const errors: string[] = [];
  const saver = new PlaceSaver({
    put: (entryId, at, expected) =>
      new Promise((answer, fail) => {
        calls.push({ entryId, at, expected, answer, fail });
      }),
    isConflict: (error) => error instanceof Error && error.message === "conflict",
    onConflict: (id) => conflicts.push(id),
    onError: (id) => errors.push(id),
  });
  const nth = (i: number): Call => {
    const call = calls[i];
    if (!call) throw new Error(`no call ${String(i)}`);
    return call;
  };
  return { saver, calls, nth, conflicts, errors };
}

describe("PlaceSaver", () => {
  it("sends quick drags one after the other, only the newest of those waiting", async () => {
    const { saver, calls, nth } = setup();
    saver.save("a", { x: 1, y: 1 });
    await tick();
    saver.save("a", { x: 2, y: 2 });
    saver.save("a", { x: 3, y: 3 });
    await tick();
    expect(calls).toHaveLength(1);
    expect(nth(0)).toMatchObject({ at: { x: 1, y: 1 }, expected: 0 });
    expect([...saver.unsaved]).toEqual(["a"]);
    nth(0).answer(1);
    await tick();
    expect(calls).toHaveLength(2);
    expect(nth(1)).toMatchObject({ at: { x: 3, y: 3 }, expected: 1 });
    nth(1).answer(2);
    await saver.idle();
    expect(saver.unsaved.size).toBe(0);
  });

  it("uses the versions read from the server and forgets a place that was let go", async () => {
    const { saver, nth } = setup();
    saver.load([{ entryId: "a", x: 0, y: 0, version: 7 }]);
    saver.save("a", null);
    await tick();
    expect(nth(0)).toMatchObject({ at: null, expected: 7 });
    nth(0).answer(0);
    await saver.idle();
    saver.save("a", { x: 5, y: 5 });
    await tick();
    expect(nth(1)).toMatchObject({ expected: 0 });
    nth(1).answer(1);
    await saver.idle();
  });

  it("tells a conflict from another failure, and can save again afterwards", async () => {
    const { saver, nth, conflicts, errors } = setup();
    saver.save("a", { x: 1, y: 1 });
    saver.save("b", { x: 1, y: 1 });
    await tick();
    nth(0).fail(new Error("conflict"));
    nth(1).fail(new Error("offline"));
    await saver.idle();
    expect(conflicts).toEqual(["a"]);
    expect(errors).toEqual(["b"]);
    saver.save("b", { x: 2, y: 2 });
    await tick();
    expect(nth(2)).toMatchObject({ entryId: "b", expected: 0 });
    nth(2).answer(1);
    await saver.idle();
  });

  it("keeps places inside the plane the server accepts", async () => {
    const { saver, nth } = setup();
    saver.save("a", { x: 1e9, y: -1e9 });
    await tick();
    expect(nth(0).at).toEqual({ x: MAX_PLACE, y: -MAX_PLACE });
    nth(0).answer(1);
    await saver.idle();
  });
});
