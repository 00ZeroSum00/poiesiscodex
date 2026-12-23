import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as readyGet } from "@/app/api/ready/route.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import { db } from "@/server/db/client.ts";
import { checkMigrations, readiness } from "@/server/health/checks.ts";
import { newId } from "@/server/ids.ts";
import { createOwner, resetDb } from "./helpers.ts";

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("baseline migration", () => {
  it("installs the citext and pg_trgm extensions", async () => {
    const rows = await db.$queryRaw<{ extname: string }[]>`SELECT extname FROM pg_extension`;
    const names = rows.map((row) => row.extname);
    expect(names).toEqual(expect.arrayContaining(["citext", "pg_trgm"]));
  });

  it("emails are unique regardless of case", async () => {
    await db.user.create({ data: { id: newId(), name: "A", email: "Same@Example.test" } });
    await expect(
      db.user.create({ data: { id: newId(), name: "B", email: "same@example.test" } }),
    ).rejects.toThrow();
  });

  it("CHECK constraints reject impossible values", async () => {
    const { workspaceId } = await createOwner();
    await expect(
      db.job.create({ data: { id: newId(), type: "x", workspaceId, progress: 101 } }),
    ).rejects.toThrow();
    await expect(db.$executeRaw`UPDATE "UserPreference" SET "version" = 0`).rejects.toThrow();
    await expect(
      db.$executeRaw`UPDATE "UserPreference" SET "editor" = '[]'::jsonb`,
    ).rejects.toThrow();
    await expect(
      db.user.create({ data: { id: newId(), name: "   ", email: "blank@example.test" } }),
    ).rejects.toThrow();
  });

  it("job idempotency keys are unique", async () => {
    await db.job.create({ data: { id: newId(), type: "x", idempotencyKey: "k1" } });
    await expect(
      db.job.create({ data: { id: newId(), type: "x", idempotencyKey: "k1" } }),
    ).rejects.toThrow();
  });
});

describe("audit events (FND-017)", () => {
  it("are immutable: UPDATE is rejected by the database trigger", async () => {
    await recordAudit(db, {
      actorId: null,
      action: "auth.sign_in_failed",
      metadata: { failures: 1 },
    });
    await expect(db.$executeRaw`UPDATE "AuditEvent" SET "action" = 'tampered'`).rejects.toThrow(
      /immutable/,
    );
    const row = await db.auditEvent.findFirstOrThrow();
    expect(row.action).toBe("auth.sign_in_failed");
  });

  it("outlive the user they mention", async () => {
    const { userId } = await createOwner();
    // Remove the workspace (owner FK is RESTRICT) and then the user.
    await db.workspace.deleteMany();
    await db.user.delete({ where: { id: userId } });
    const remaining = await db.auditEvent.findMany({ where: { actorId: userId } });
    expect(remaining.length).toBeGreaterThan(0);
  });

  it("the writer refuses metadata that could carry secrets or content", async () => {
    await expect(
      recordAudit(db, { actorId: null, action: "auth.sign_in", metadata: { password: "x" } }),
    ).rejects.toThrow(/not allowed/);
    await expect(
      recordAudit(db, { actorId: null, action: "auth.sign_in", metadata: { sceneText: "x" } }),
    ).rejects.toThrow(/not allowed/);
    expect(await db.auditEvent.count()).toBe(0);
  });
});

describe("readiness (FND-010)", () => {
  it("reports ready when the database is up and every migration is applied", async () => {
    const response = await readyGet();
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      status: string;
      checks: Record<string, { state: string }>;
    };
    expect(body.status).toBe("ready");
    expect(body.checks.migrations?.state).toBe("ok");
    // No connection strings or paths in the output.
    expect(JSON.stringify(body)).not.toMatch(/postgres|\\\\|\/data/);
  });

  it("fails when the app ships a migration the database has not applied", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "poiesis-migrations-"));
    const real = await import("node:fs/promises").then((fs) =>
      fs.readdir(path.join(process.cwd(), "prisma", "migrations"), { withFileTypes: true }),
    );
    for (const entry of real.filter((e) => e.isDirectory()))
      await mkdir(path.join(dir, entry.name));
    await mkdir(path.join(dir, "29991231000000_not_applied"));
    const result = await checkMigrations(db, dir);
    expect(result.state).toBe("fail");
    expect(result.detail).toMatchObject({ pending: 1 });
  });

  it("reports not_ready when the asset directory is unusable", async () => {
    const result = await readiness(db, "\0invalid");
    expect(result.status).toBe("not_ready");
    expect(result.checks.disk.state).toBe("fail");
  });
});
