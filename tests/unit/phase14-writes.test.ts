import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// MP§11 Phase 14 gate: "no new feature changes existing novel data without transaction".
// Every write in the Phase 14 services goes through a transaction client (`tx`), never the
// shared client, so a refused or failed change leaves nothing half done. The integration tests
// show the refusals store nothing; this keeps a later edit from slipping a direct write in.

const SERVICES = [
  "src/server/services/chronology/calendars.ts",
  "src/server/services/chronology/events.ts",
  "src/server/services/atlas/maps.ts",
  "src/server/services/codex/relations.ts",
  "src/server/services/codex/family.ts",
  "src/server/services/codex/family-tree.ts",
  "src/server/services/codex/graph.ts",
  "src/server/services/bundle/import.ts",
];

const WRITE =
  /\b(?!tx\b)([A-Za-z_]+)\.[a-zA-Z]+\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(/g;

describe("Phase 14 writes run in transactions (MP§11 P14 gate)", () => {
  it.each(SERVICES)("%s writes only through a transaction", (file) => {
    const source = readFileSync(path.resolve(file), "utf8");
    const direct = [...source.matchAll(WRITE)].map((match) => match[0]);
    expect(direct).toEqual([]);
  });

  it("finds a direct write when there is one", () => {
    const sample = "await client.storyEvent.update({ where }); await tx.storyEvent.update({});";
    expect([...sample.matchAll(WRITE)].map((match) => match[1])).toEqual(["client"]);
  });
});
