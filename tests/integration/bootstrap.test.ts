import { spawnSync } from "node:child_process";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as setupGet, POST as setupPost } from "@/app/api/v1/setup/route.ts";
import { POST as authPost } from "@/app/api/auth/[...all]/route.ts";
import { db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { bootstrapOwner } from "@/server/services/setup/bootstrap.ts";
import { OWNER, call, issueToken, makeRequest, resetDb } from "./helpers.ts";

function runTokenScript(): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, ["scripts/owner-setup-token.ts", "--json"], {
    env: { ...process.env },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

beforeEach(async () => {
  await resetDb();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("owner setup token script", () => {
  it("prints a token once and stores only its hash, valid for 30 minutes", async () => {
    const result = runTokenScript();
    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as {
      token: string;
      expiresAt: string;
      setupUrl: string;
    };
    expect(output.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(output.setupUrl).toBe("http://localhost:3210/setup");
    const rows = await db.ownerSetupToken.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).not.toContain(output.token);
    const minutes = ((rows[0]?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
  });

  it("issuing a new token cancels the previous unused one", async () => {
    const first = JSON.parse(runTokenScript().stdout) as { token: string };
    runTokenScript();
    await expect(bootstrapOwner(db, { token: first.token, ...OWNER })).rejects.toMatchObject({
      code: "invalid_request",
    });
  });

  it("refuses once an owner exists", async () => {
    const { token } = JSON.parse(runTokenScript().stdout) as { token: string };
    await bootstrapOwner(db, { token, ...OWNER });
    const again = runTokenScript();
    expect(again.status).toBe(2);
    expect(again.stderr).toMatch(/already exists/);
  });
});

describe("owner bootstrap (FND-005)", () => {
  it("creates the owner, credential, preferences, workspace and membership in one go", async () => {
    const token = await issueToken();
    const { userId, workspaceId } = await bootstrapOwner(db, { token, ...OWNER });
    const user = await db.user.findUniqueOrThrow({
      where: { id: userId },
      include: { accounts: true, preference: true, memberships: true },
    });
    expect(user.role).toBe("owner");
    expect(user.accounts).toHaveLength(1);
    expect(user.accounts[0]?.providerId).toBe("credential");
    // Stored as a scrypt hash, never the password itself.
    expect(user.accounts[0]?.password).not.toContain(OWNER.password);
    expect(user.preference).toMatchObject({ theme: "dark", version: 1 });
    expect(user.memberships).toEqual([expect.objectContaining({ workspaceId, role: "owner" })]);
    // IDs are UUIDv7 (ADR-011).
    expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("a token works only once", async () => {
    const token = await issueToken();
    await bootstrapOwner(db, { token, ...OWNER });
    await expect(
      bootstrapOwner(db, { token, ...OWNER, email: "second@example.test" }),
    ).rejects.toMatchObject({ code: "conflict" });
    expect(await db.user.count()).toBe(1);
  });

  it("rejects an expired token", async () => {
    const token = await issueToken(-1);
    await expect(bootstrapOwner(db, { token, ...OWNER })).rejects.toBeInstanceOf(ApiError);
    expect(await db.user.count()).toBe(0);
  });

  it("rejects an unknown token and audits the attempt", async () => {
    await expect(bootstrapOwner(db, { token: "x".repeat(43), ...OWNER })).rejects.toMatchObject({
      code: "invalid_request",
    });
    expect(await db.user.count()).toBe(0);
    expect(await db.auditEvent.count({ where: { action: "setup.token_rejected" } })).toBe(1);
  });

  it("two simultaneous setups with the same token produce exactly one owner", async () => {
    const token = await issueToken();
    const results = await Promise.allSettled([
      bootstrapOwner(db, { token, ...OWNER }),
      bootstrapOwner(db, { token, ...OWNER, email: "racer@example.test" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db.user.count()).toBe(1);
  });

  it("the database refuses a second owner even if application checks were bypassed", async () => {
    const token = await issueToken();
    await bootstrapOwner(db, { token, ...OWNER });
    await expect(
      db.user.create({
        data: {
          id: crypto.randomUUID(),
          name: "Second",
          email: "second@example.test",
          role: "owner",
        },
      }),
    ).rejects.toThrow();
  });
});

describe("setup API", () => {
  it("reports whether setup is complete", async () => {
    const before = await call(setupGet, makeRequest("/api/v1/setup"));
    expect(await before.json()).toEqual({ complete: false });
    const token = await issueToken();
    await bootstrapOwner(db, { token, ...OWNER });
    const after = await call(setupGet, makeRequest("/api/v1/setup"));
    expect(await after.json()).toEqual({ complete: true });
  });

  it("completes setup over HTTP, after which the owner can sign in", async () => {
    const token = await issueToken();
    const response = await call(
      setupPost,
      makeRequest("/api/v1/setup", { body: { token, ...OWNER } }),
    );
    expect(response.status).toBe(201);
    const signIn = await authPost(
      makeRequest("/api/auth/sign-in/email", {
        body: { email: OWNER.email, password: OWNER.password },
      }),
    );
    expect(signIn.status).toBe(200);
  });

  it("validates input and rejects short passwords with field details", async () => {
    const token = await issueToken();
    const response = await call(
      setupPost,
      makeRequest("/api/v1/setup", { body: { token, ...OWNER, password: "short" } }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: { code: string; details: { issues: { path: string }[] } };
    };
    expect(body.error.code).toBe("invalid_request");
    expect(body.error.details.issues.map((issue) => issue.path)).toContain("password");
    expect(await db.user.count()).toBe(0);
  });

  it("rejects unexpected fields (strict schema), e.g. an attempt to set a role", async () => {
    const token = await issueToken();
    const response = await call(
      setupPost,
      makeRequest("/api/v1/setup", { body: { token, ...OWNER, role: "member" } }),
    );
    expect(response.status).toBe(400);
  });

  it("rejects a cross-origin setup request", async () => {
    const token = await issueToken();
    const response = await call(
      setupPost,
      makeRequest("/api/v1/setup", { body: { token, ...OWNER }, origin: "http://evil.example" }),
    );
    expect(response.status).toBe(403);
    expect(await db.user.count()).toBe(0);
  });
});
