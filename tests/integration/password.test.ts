import { spawnSync } from "node:child_process";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { POST as authPost } from "@/app/api/auth/[...all]/route.ts";
import { POST as changePost } from "@/app/api/v1/account/password/route.ts";
import { GET as meGet } from "@/app/api/v1/me/route.ts";
import { POST as resetPost } from "@/app/api/v1/password-reset/route.ts";
import { hashSetupToken } from "@/server/auth/setup-token-hash.ts";
import { FREE_FAILURES } from "@/server/auth/throttle.ts";
import { db } from "@/server/db/client.ts";
import { newId } from "@/server/ids.ts";
import { OWNER, call, cookieFrom, createOwner, makeRequest, resetDb } from "./helpers.ts";

// Changing and resetting the password (P18-02, ADR-142).

const NEW = "a different long passphrase";
let ip = 0;

async function signIn(password: string): Promise<Response> {
  ip += 1;
  return authPost(
    makeRequest("/api/auth/sign-in/email", {
      body: { email: OWNER.email, password },
      headers: { "x-forwarded-for": `198.51.100.${String(ip % 250)}` },
    }),
  );
}
const change = (cookie: string, currentPassword: string, newPassword: string) =>
  call(
    changePost,
    makeRequest("/api/v1/account/password", { cookie, body: { currentPassword, newPassword } }),
  );
const reset = (token: string, newPassword: string) =>
  call(resetPost, makeRequest("/api/v1/password-reset", { body: { token, newPassword } }));
const me = async (cookie: string) =>
  (await call(meGet, makeRequest("/api/v1/me", { cookie }))).status;

function runResetScript(): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ["scripts/owner-reset-password.ts", "--json"], {
    env: { ...process.env },
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
function issueReset(): { token: string; resetUrl: string } {
  const r = runResetScript();
  expect(r.status, r.stderr).toBe(0);
  return JSON.parse(r.stdout) as { token: string; resetUrl: string };
}

beforeEach(async () => {
  await resetDb();
  await createOwner();
});
afterAll(async () => {
  await db.$disconnect();
});

describe("changing the password", () => {
  it("needs the current one, keeps this browser and signs the others out", async () => {
    const here = cookieFrom(await signIn(OWNER.password));
    const there = cookieFrom(await signIn(OWNER.password));
    const response = await change(here, OWNER.password, NEW);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ signedOut: 1 });
    expect(await me(here)).toBe(200);
    expect(await me(there)).toBe(401);
    expect((await signIn(OWNER.password)).status).toBe(401);
    expect((await signIn(NEW)).status).toBe(200);
  });

  it("refuses a wrong current password, a short one and the same one, changing nothing", async () => {
    const cookie = cookieFrom(await signIn(OWNER.password));
    const other = cookieFrom(await signIn(OWNER.password));
    const before = await db.account.findFirstOrThrow();
    expect((await change(cookie, "not my password", NEW)).status).toBe(400);
    expect((await change(cookie, OWNER.password, "short")).status).toBe(400);
    expect((await change(cookie, OWNER.password, OWNER.password)).status).toBe(400);
    expect((await db.account.findFirstOrThrow()).password).toBe(before.password);
    expect(await me(other)).toBe(200);
  });

  it("locks after repeated wrong tries, sharing the count with sign-in", async () => {
    const cookie = cookieFrom(await signIn(OWNER.password));
    for (let i = 0; i < FREE_FAILURES; i += 1) {
      expect((await change(cookie, `wrong ${String(i)}`, NEW)).status).toBe(400);
    }
    const locked = await change(cookie, OWNER.password, NEW);
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await signIn(OWNER.password)).status).toBe(429);
  });

  it("is refused from another origin and without a session", async () => {
    const cookie = cookieFrom(await signIn(OWNER.password));
    const body = { currentPassword: OWNER.password, newPassword: NEW };
    const foreign = await call(
      changePost,
      makeRequest("/api/v1/account/password", { cookie, body, origin: "http://evil.example" }),
    );
    expect(foreign.status).toBe(403);
    expect((await change("", OWNER.password, NEW)).status).toBe(401);
    expect((await signIn(OWNER.password)).status).toBe(200);
  });

  it("can't go around the lockout through the library's own endpoints", async () => {
    const cookie = cookieFrom(await signIn(OWNER.password));
    for (const path of ["change-password", "verify-password"]) {
      const response = await authPost(
        makeRequest(`/api/auth/${path}`, {
          cookie,
          body: { currentPassword: OWNER.password, password: OWNER.password, newPassword: NEW },
        }),
      );
      expect(response.status, path).toBe(404);
    }
  });
});

describe("resetting a lost password", () => {
  it("prints a one-time link, stores only a hash, and changes nothing by itself", async () => {
    const { token, resetUrl } = issueReset();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(resetUrl).toBe(`http://localhost:3210/reset-password#${token}`);
    const rows = await db.verification.findMany();
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(token);
    const minutes = ((rows[0]?.expiresAt.getTime() ?? 0) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(29);
    expect(minutes).toBeLessThanOrEqual(30);
    expect((await signIn(OWNER.password)).status).toBe(200);
  });

  it("sets the password once, ends every session and lifts a lockout", async () => {
    const cookie = cookieFrom(await signIn(OWNER.password));
    for (let i = 0; i < FREE_FAILURES; i += 1) await signIn(`forgotten ${String(i)}`);
    expect((await signIn(OWNER.password)).status).toBe(429);
    const { token } = issueReset();
    expect((await reset(token, NEW)).status).toBe(200);
    expect(await me(cookie)).toBe(401);
    expect((await signIn(NEW)).status).toBe(200);
    expect((await signIn(OWNER.password)).status).toBe(401);
    expect((await reset(token, "yet another passphrase")).status).toBe(400);
    expect((await signIn(NEW)).status).toBe(200);
  });

  it("two simultaneous uses of one link: exactly one works", async () => {
    const { token } = issueReset();
    const statuses = await Promise.all([reset(token, NEW), reset(token, `${NEW} too`)]);
    expect(statuses.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it("refuses expired, replaced, made-up and setup tokens", async () => {
    const first = issueReset().token;
    const second = issueReset().token;
    expect((await reset(first, NEW)).status).toBe(400);
    expect((await reset("x".repeat(43), NEW)).status).toBe(400);
    const setup = "s".repeat(43);
    await db.ownerSetupToken.create({
      data: {
        id: newId(),
        tokenHash: hashSetupToken(setup),
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect((await reset(setup, NEW)).status).toBe(400);
    await db.verification.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await reset(second, NEW)).status).toBe(400);
    expect((await signIn(OWNER.password)).status).toBe(200);
  });

  it("a too-short password doesn't use the link up; a password change cancels it", async () => {
    const { token } = issueReset();
    expect((await reset(token, "short")).status).toBe(400);
    const cookie = cookieFrom(await signIn(OWNER.password));
    expect((await change(cookie, OWNER.password, NEW)).status).toBe(200);
    expect((await reset(token, "a third long passphrase")).status).toBe(400);
  });

  it("the command refuses when there is no owner", async () => {
    await resetDb();
    const r = runResetScript();
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/no owner account/);
    expect(await db.verification.count()).toBe(0);
  });
});

it("audits changes and resets without passwords, tokens or the email", async () => {
  const cookie = cookieFrom(await signIn(OWNER.password));
  await change(cookie, "not my password", NEW);
  await change(cookie, OWNER.password, NEW);
  const { token } = issueReset();
  await reset("x".repeat(43), NEW);
  await reset(token, OWNER.password);
  const events = await db.auditEvent.findMany();
  const actions = events.map((e) => e.action);
  for (const action of [
    "auth.password_changed",
    "auth.password_change_refused",
    "auth.password_reset",
    "auth.password_reset_refused",
  ]) {
    expect(actions).toContain(action);
  }
  const text = JSON.stringify(events);
  for (const secret of [OWNER.password, NEW, token, OWNER.email])
    expect(text).not.toContain(secret);
});
