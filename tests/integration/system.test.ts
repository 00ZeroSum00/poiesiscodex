import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { hashPassword } from "better-auth/crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as system from "@/app/api/v1/system/route.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import type { SystemStatusDto } from "@/shared/schemas/system.ts";
import {
  OTHER,
  OWNER,
  call,
  createOtherWorkspace,
  createOwner,
  makeRequest,
  resetDb,
  signIn,
} from "./helpers.ts";

// Settings → System (P16-01, FND-026): the server's version, database, migrations and disk,
// for the instance owner only, with nothing in it that could leak a path or a secret.

const EDITOR = { email: "editor@example.test", password: "an editor password long enough" };

let cookie = "";
let workspaceId = "";

beforeEach(async () => {
  await resetDb();
  ({ workspaceId } = await createOwner());
  cookie = await signIn(OWNER.email, OWNER.password);
});

afterAll(async () => {
  await db.$disconnect();
});

const get = (as: string) => call(system.GET, makeRequest("/api/v1/system", { cookie: as }), {});

async function addEditor(): Promise<string> {
  const userId = newId();
  await db.user.create({
    data: { id: userId, name: "Ed Itor", email: EDITOR.email, role: "member" },
  });
  await db.account.create({
    data: {
      id: newId(),
      accountId: userId,
      providerId: "credential",
      userId,
      password: await hashPassword(EDITOR.password),
    },
  });
  await db.membership.create({ data: { id: newId(), workspaceId, userId, role: "editor" } });
  return signIn(EDITOR.email, EDITOR.password);
}

describe("system status (P16-01)", () => {
  it("reports the version, database, migrations and disk to the owner", async () => {
    const res = await get(cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as SystemStatusDto;

    const pkg = JSON.parse(await readFile("package.json", "utf8")) as { version: string };
    expect(body.app.version).toBe(pkg.version);
    expect(body.app.nodeVersion).toBe(process.versions.node);
    expect(Date.parse(body.app.startedAt)).toBeLessThanOrEqual(Date.now());

    const shipped = (await readdir(path.join("prisma", "migrations"), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(body.migrations).toMatchObject({
      state: "ok",
      expected: shipped.length,
      applied: shipped.length,
      pending: 0,
      failed: 0,
      latest: { name: shipped.at(-1) },
    });
    expect(body.database.state).toBe("ok");
    expect(body.database.serverVersion).toMatch(/^\d+\.\d+$/);
    expect(body.database.sizeBytes).toBeGreaterThan(0);
    expect(body.disk.freeBytes).toBeGreaterThan(0);
    expect(body.disk.totalBytes).toBeGreaterThanOrEqual(body.disk.freeBytes ?? 0);
    expect(["ready", "degraded"]).toContain(body.status);

    // Nothing that names a place on disk, a connection or a secret.
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/postgres(ql)?:\/\/|[A-Za-z]:\\\\|\/data\/|assets|password|secret/i);
    // Reading it records nothing.
    expect(await db.auditEvent.count({ where: { action: { startsWith: "system" } } })).toBe(0);
  });

  it("shows a migration the database hasn't had as waiting", async () => {
    const [last] = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM _prisma_migrations ORDER BY migration_name DESC LIMIT 1`;
    // Disposable test database only: hide the newest migration for this check, then put it back.
    await db.$executeRaw`UPDATE _prisma_migrations SET rolled_back_at = now() WHERE id = ${last?.id}`;
    try {
      const body = (await (await get(cookie)).json()) as SystemStatusDto;
      expect(body.status).toBe("not_ready");
      expect(body.migrations).toMatchObject({ state: "fail", pending: 1 });
    } finally {
      await db.$executeRaw`UPDATE _prisma_migrations SET rolled_back_at = NULL WHERE id = ${last?.id}`;
    }
  });

  it("is the instance owner's alone", async () => {
    expect((await get("")).status).toBe(401);
    expect((await get(await addEditor())).status).toBe(404);
    await createOtherWorkspace();
    const other = await signIn(OTHER.email, OTHER.password);
    expect((await get(other)).status).toBe(404);
  });
});

describe("backups in system status (P16-03)", () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);
  const run = (data: Partial<Parameters<typeof db.backupRun.create>[0]["data"]>) =>
    db.backupRun.create({
      data: { id: newId(), source: "production", appVersion: "1.0.0", ...data },
    });

  it("says no backup exists yet", async () => {
    const body = (await (await get(cookie)).json()) as SystemStatusDto;
    expect(body.backups).toEqual({ available: true, lastRun: null, lastSuccess: null });
  });

  it("reports the newest attempt and the newest success, without paths", async () => {
    await run({
      status: "succeeded",
      startedAt: hoursAgo(30),
      finishedAt: hoursAgo(29.9),
      name: "poiesiscodex-20261219T030000Z",
      bytes: 5_000_000n,
      files: 12,
      removed: 1,
      destFreeBytes: 900_000_000_000n,
      destTotalBytes: 1_000_000_000_000n,
    });
    await run({
      status: "failed",
      startedAt: hoursAgo(2),
      finishedAt: hoursAgo(2),
      problem: "destination_missing",
    });
    const body = (await (await get(cookie)).json()) as SystemStatusDto;
    expect(body.backups.lastRun).toMatchObject({
      status: "failed",
      problem: "destination_missing",
    });
    const finished = hoursAgo(29.9);
    expect(body.backups.lastSuccess).toMatchObject({
      bytes: 5_000_000,
      files: 12,
      destinationFreeBytes: 900_000_000_000,
      destinationTotalBytes: 1_000_000_000_000,
    });
    expect(
      Math.abs(Date.parse(body.backups.lastSuccess?.finishedAt ?? "") - finished.getTime()),
    ).toBeLessThan(60_000);
    // Folder names stay in the database; the page needs only times and sizes.
    expect(JSON.stringify(body.backups)).not.toMatch(/poiesiscodex-2026|[A-Za-z]:[\\/]|\/backups/);
  });

  it("only accepts runs that hold together (database checks)", async () => {
    await expect(run({ status: "failed", finishedAt: new Date() })).rejects.toThrow();
    await expect(run({ status: "succeeded" })).rejects.toThrow();
    await expect(run({ problem: "D:\\PoiesisCodexBackups is gone" })).rejects.toThrow();
    await expect(run({ source: "elsewhere" })).rejects.toThrow();
    await expect(
      run({ status: "succeeded", finishedAt: new Date(), name: "../../etc" }),
    ).rejects.toThrow();
    await expect(run({ status: "running" })).resolves.toBeTruthy();
  });
});
