// Upgrade and recovery rules (P16-04, ADR-135): when an upgrade may go ahead, what happens
// when it fails at each point, and which backups recovery accepts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  compareVersions,
  parseUpgradeMarker,
  planUpgrade,
  recoverProblems,
  takeOptions,
  upgradeFailureAction,
  type UpgradeMarker,
} from "../../scripts/lib/prod.ts";

const root = path.resolve(import.meta.dirname, "../..");
const M1 = "20261101000000_one";
const M2 = "20261201000000_two";
const M3 = "20261220000000_three";

describe("version order", () => {
  it("orders releases and pre-releases the semantic-versioning way", () => {
    const sorted = [
      "1.0.0",
      "0.9.9",
      "1.0.0-rc.10",
      "1.0.0-rc.2",
      "1.0.0-rc.1",
      "1.0.1",
      "1.0.0-beta",
      "1.10.0",
      "1.2.0",
    ].sort(compareVersions);
    expect(sorted).toEqual([
      "0.9.9",
      "1.0.0-beta",
      "1.0.0-rc.1",
      "1.0.0-rc.2",
      "1.0.0-rc.10",
      "1.0.0",
      "1.0.1",
      "1.2.0",
      "1.10.0",
    ]);
    expect(compareVersions("1.0.0-rc.1", "1.0.0-rc.1")).toBe(0);
    expect(() => compareVersions("1.0", "1.0.0")).toThrow();
  });
});

describe("whether prod:upgrade may go ahead", () => {
  const base = {
    installed: "1.0.0-rc.1",
    next: "1.0.0",
    applied: [M1, M2],
    failed: [],
    available: [M1, M2, M3],
    marker: undefined,
  };

  it("lists the new database updates", () => {
    expect(planUpgrade(base)).toEqual({ kind: "proceed", pending: [M3], resume: false });
    expect(planUpgrade({ ...base, available: [M1, M2] })).toEqual({
      kind: "proceed",
      pending: [],
      resume: false,
    });
  });

  it("does nothing when the version is already installed", () => {
    expect(planUpgrade({ ...base, next: "1.0.0-rc.1" }).kind).toBe("current");
  });

  it("refuses to go back to an older version", () => {
    const plan = planUpgrade({ ...base, installed: "1.0.1" });
    expect(plan.kind).toBe("refuse");
    expect(JSON.stringify(plan)).toContain("prod-recover");
  });

  it("refuses a database with updates this version doesn't know", () => {
    const plan = planUpgrade({ ...base, applied: [M1, M2, "20261231000000_future"] });
    expect(plan.kind).toBe("refuse");
    expect(JSON.stringify(plan)).toContain("20261231000000_future");
  });

  it("refuses when an earlier database update failed and was never resolved", () => {
    expect(planUpgrade({ ...base, applied: [M1], failed: [M2] }).kind).toBe("refuse");
  });

  const marker: UpgradeMarker = {
    from: "1.0.0-rc.1",
    to: "1.0.0",
    backup: "poiesiscodex-20261220T120000Z",
    startedAt: "2026-12-20T12:00:00.000Z",
  };

  it("continues an unfinished upgrade to the same version, including a failed update of it", () => {
    expect(planUpgrade({ ...base, marker, applied: [M1, M2], failed: [M3] })).toEqual({
      kind: "proceed",
      pending: [M3],
      resume: true,
    });
    // Even when the settings file still names the old version and all updates are applied.
    expect(planUpgrade({ ...base, marker, applied: [M1, M2, M3] })).toEqual({
      kind: "proceed",
      pending: [],
      resume: true,
    });
  });

  it("refuses another version while an upgrade is unfinished", () => {
    const plan = planUpgrade({ ...base, next: "1.0.1", marker });
    expect(plan.kind).toBe("refuse");
    expect(JSON.stringify(plan)).toContain("didn't finish");
  });
});

describe("what a failed upgrade does", () => {
  const before = [M1, M2];

  it("changes nothing when the build fails, and starts the old version after a failed backup", () => {
    const none = { appliedBefore: before, appliedAfter: before, failedAfter: [] };
    expect(upgradeFailureAction({ stage: "build", ...none })).toBe("nothing-changed");
    expect(upgradeFailureAction({ stage: "backup", ...none })).toBe("start-previous");
  });

  it("starts the old version again only while no database update was applied", () => {
    expect(
      upgradeFailureAction({
        stage: "migrate",
        appliedBefore: before,
        appliedAfter: before,
        failedAfter: [],
      }),
    ).toBe("start-previous");
    expect(
      upgradeFailureAction({
        stage: "start",
        appliedBefore: before,
        appliedAfter: before,
        failedAfter: [],
      }),
    ).toBe("start-previous");
  });

  it("stops with recovery steps once an update was applied, failed part way, or can't be read", () => {
    expect(
      upgradeFailureAction({
        stage: "start",
        appliedBefore: before,
        appliedAfter: [M1, M2, M3],
        failedAfter: [],
      }),
    ).toBe("stop-and-recover");
    expect(
      upgradeFailureAction({
        stage: "migrate",
        appliedBefore: before,
        appliedAfter: before,
        failedAfter: [M3],
      }),
    ).toBe("stop-and-recover");
    expect(
      upgradeFailureAction({
        stage: "migrate",
        appliedBefore: before,
        appliedAfter: undefined,
        failedAfter: undefined,
      }),
    ).toBe("stop-and-recover");
  });
});

describe("the unfinished-upgrade record", () => {
  it("reads only a complete record", () => {
    const good = {
      from: "1.0.0-rc.1",
      to: "1.0.0",
      backup: "poiesiscodex-20261220T120000Z",
      startedAt: "x",
    };
    expect(parseUpgradeMarker(JSON.stringify(good))).toEqual(good);
    expect(parseUpgradeMarker(JSON.stringify({ ...good, to: "latest" }))).toBeUndefined();
    expect(parseUpgradeMarker("{")).toBeUndefined();
  });
});

describe("which backups prod:recover accepts", () => {
  const manifest = {
    format: "poiesiscodex-backup",
    stack: "poiesiscodex",
    appVersion: "1.0.0-rc.1",
    migrations: [M1, M2],
  };
  const input = {
    project: "poiesiscodex",
    name: "poiesiscodex-20261220T120000Z",
    manifest,
    installedMigrations: [M1, M2, M3],
  };

  it("accepts this installation's backup from the same or an older version", () => {
    expect(recoverProblems(input)).toEqual([]);
  });

  it("refuses another installation's backup, a development backup and unknown folders", () => {
    expect(recoverProblems({ ...input, manifest: { ...manifest, stack: "development" } })).toEqual([
      "it was made by development, not poiesiscodex",
    ]);
    expect(recoverProblems({ ...input, project: "poiesiscodex-rehearsal-x" })).toHaveLength(1);
    expect(recoverProblems({ ...input, name: "my-copy" })).toHaveLength(1);
    expect(recoverProblems({ ...input, manifest: { ...manifest, format: "zip" } })).toHaveLength(1);
  });

  it("accepts books from the Windows edition, by their exact kind of name only (ADR-159)", () => {
    const from = (stack: string) => recoverProblems({ ...input, manifest: { ...manifest, stack } });
    expect(from("poiesiscodex-windows-0a1b2c3d")).toEqual([]);
    for (const other of ["poiesiscodex-windows", "poiesiscodex-windows-x", "x-windows-0a1b2c3d"])
      expect(from(other)).toHaveLength(1);
  });

  it("refuses a backup from a newer version than the one installed", () => {
    const problems = recoverProblems({
      ...input,
      manifest: {
        ...manifest,
        appVersion: "1.1.0",
        migrations: [M1, M2, M3, "20270101000000_new"],
      },
    });
    expect(problems.join()).toContain("newer version (1.1.0)");
  });
});

describe("script arguments", () => {
  it("separates the backup folder, script options and the target options", () => {
    const parsed = takeOptions(
      [
        "--",
        "D:/b/poiesiscodex-20261220T120000Z",
        "--confirm",
        "poiesiscodex-20261220T120000Z",
        "--project",
        "poiesiscodex-rehearsal-x",
        "--port=3231",
        "--settings",
        "C:/s/.env.x",
      ],
      ["confirm", "restore-port"],
    );
    expect(parsed.positionals).toEqual(["D:/b/poiesiscodex-20261220T120000Z"]);
    expect(parsed.options.get("confirm")).toBe("poiesiscodex-20261220T120000Z");
    expect(parsed.rest).toEqual([
      "--project",
      "poiesiscodex-rehearsal-x",
      "--port=3231",
      "--settings",
      "C:/s/.env.x",
    ]);
    expect(() => takeOptions(["--confirm"], ["confirm"])).toThrow("needs a value");
  });
});

describe("the recover service", () => {
  const compose = readFileSync(path.join(root, "compose.yaml"), "utf8");
  const lines = compose.split(/\r?\n/);
  const start = lines.indexOf("  recover:");
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {0,2}\S/.test(line));
  const block = rest.slice(0, end).join("\n");

  it("runs only on demand, limited like the others, and reads the backup folder read-only", () => {
    expect(start).toBeGreaterThan(-1);
    expect(block).toContain('profiles: ["recover"]');
    expect(block).toContain('restart: "no"');
    expect(block).toContain('user: "1000:1000"');
    expect(block).toContain("read_only: true");
    expect(block).toContain("cap_drop: [ALL]");
    expect(block).toContain("networks: [internal]");
    expect(block).not.toMatch(/ports:/);
    expect(block).toMatch(/target: \/backups\n\s+read_only: true/);
    expect(block).toContain("create_host_path: false");
  });

  it("is in the backup image", () => {
    const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
    expect(dockerfile).toContain("scripts/prod-recover-run.ts");
    expect(block).toContain("-backup:${POIESIS_VERSION:?set in env file}");
  });
});
