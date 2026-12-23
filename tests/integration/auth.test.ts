import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route.ts";
import { GET as meGet } from "@/app/api/v1/me/route.ts";
import { FREE_FAILURES, throttleKey } from "@/server/auth/throttle.ts";
import { db } from "@/server/db/client.ts";
import { OWNER, cookieFrom, createOwner, makeRequest, resetDb } from "./helpers.ts";

function signIn(
  email: string,
  password: string,
  extra: { origin?: string | null; ip?: string } = {},
) {
  return authPost(
    makeRequest("/api/auth/sign-in/email", {
      body: { email, password },
      ...(extra.origin === undefined ? {} : { origin: extra.origin }),
      headers: { "x-forwarded-for": extra.ip ?? "203.0.113.10" },
    }),
  );
}

beforeEach(async () => {
  await resetDb();
  await createOwner();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("sign-in and sessions (FND-006)", () => {
  it("signs in with the owner's password and sets an HttpOnly, SameSite=Lax session cookie", async () => {
    const response = await signIn(OWNER.email, OWNER.password);
    expect(response.status).toBe(200);
    const setCookie = response.headers.getSetCookie().join("\n");
    expect(setCookie).toMatch(/poiesis\.session_token=/);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);

    const me = await meGet(makeRequest("/api/v1/me", { cookie: cookieFrom(response) }), {
      params: Promise.resolve({}),
    });
    expect(me.status).toBe(200);
    const body = (await me.json()) as { user: { email: string; role: string } };
    expect(body.user).toMatchObject({ email: OWNER.email, role: "owner" });
  });

  it("treats email case-insensitively", async () => {
    const response = await signIn(OWNER.email.toUpperCase(), OWNER.password);
    expect(response.status).toBe(200);
  });

  it("rejects a wrong password with 401 and no session cookie", async () => {
    const response = await signIn(OWNER.email, "not the password at all");
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie().join("")).not.toMatch(/session_token=[^;]/);
  });

  it("gives the same answer for an unknown email as for a wrong password", async () => {
    const unknown = await signIn("nobody@example.test", "not the password at all");
    const wrong = await signIn(OWNER.email, "not the password at all");
    expect(unknown.status).toBe(wrong.status);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  it("logout ends the session server-side, so the old cookie stops working", async () => {
    const signedIn = await signIn(OWNER.email, OWNER.password);
    const cookie = cookieFrom(signedIn);
    const out = await authPost(makeRequest("/api/auth/sign-out", { body: {}, cookie }));
    expect(out.status).toBe(200);
    expect(await db.session.count()).toBe(0);
    const me = await meGet(makeRequest("/api/v1/me", { cookie }), { params: Promise.resolve({}) });
    expect(me.status).toBe(401);
  });

  it("revoke-sessions signs out every browser", async () => {
    const a = cookieFrom(await signIn(OWNER.email, OWNER.password));
    await signIn(OWNER.email, OWNER.password, { ip: "203.0.113.11" });
    expect(await db.session.count()).toBe(2);
    const response = await authPost(
      makeRequest("/api/auth/revoke-sessions", { body: {}, cookie: a }),
    );
    expect(response.status).toBe(200);
    expect(await db.session.count()).toBe(0);
  });

  it("an expired session is rejected", async () => {
    const cookie = cookieFrom(await signIn(OWNER.email, OWNER.password));
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    const me = await meGet(makeRequest("/api/v1/me", { cookie }), { params: Promise.resolve({}) });
    expect(me.status).toBe(401);
  });

  it("a forged cookie is rejected", async () => {
    const me = await meGet(
      makeRequest("/api/v1/me", { cookie: "poiesis.session_token=forged.value" }),
      { params: Promise.resolve({}) },
    );
    expect(me.status).toBe(401);
  });
});

describe("no public sign-up (FND-005)", () => {
  it("refuses to create accounts through Better Auth's sign-up endpoint", async () => {
    const response = await authPost(
      makeRequest("/api/auth/sign-up/email", {
        body: {
          name: "Intruder",
          email: "intruder@example.test",
          password: "another long password",
        },
      }),
    );
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(await db.user.count({ where: { email: "intruder@example.test" } })).toBe(0);
  });
});

describe("origin checks on auth writes (FND-007)", () => {
  it("rejects sign-in from a foreign origin", async () => {
    const response = await signIn(OWNER.email, OWNER.password, { origin: "http://evil.example" });
    expect(response.status).toBe(403);
    expect(await db.session.count()).toBe(0);
  });

  it("rejects sign-in with no Origin and no same-origin fetch metadata", async () => {
    const response = await signIn(OWNER.email, OWNER.password, { origin: null });
    expect(response.status).toBe(403);
  });

  it("rejects sign-out from a foreign origin", async () => {
    const cookie = cookieFrom(await signIn(OWNER.email, OWNER.password));
    const response = await authPost(
      makeRequest("/api/auth/sign-out", { body: {}, cookie, origin: "http://evil.example" }),
    );
    expect(response.status).toBe(403);
    expect(await db.session.count()).toBe(1);
  });

  it("allows session reads (GET) without an Origin header", async () => {
    const cookie = cookieFrom(await signIn(OWNER.email, OWNER.password));
    const response = await authGet(makeRequest("/api/auth/get-session", { cookie }));
    expect(response.status).toBe(200);
  });
});

describe("login lockout with backoff (FND-008)", () => {
  it(`locks the account after ${FREE_FAILURES} failures, even for the right password`, async () => {
    for (let i = 0; i < FREE_FAILURES; i += 1) {
      // Different source addresses, so this exercises the per-account lock, not the IP limit.
      const response = await signIn(OWNER.email, `wrong password ${i}`, { ip: `198.51.100.${i}` });
      expect(response.status).toBe(401);
    }
    const locked = await signIn(OWNER.email, OWNER.password, { ip: "198.51.100.99" });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await db.session.count()).toBe(0);

    const row = await db.loginThrottle.findUniqueOrThrow({
      where: { key: throttleKey(OWNER.email) },
    });
    expect(row.failures).toBe(FREE_FAILURES);
    // The throttle stores a hash, never the address itself.
    expect(row.key).not.toContain("@");
  });

  it("allows sign-in again once the lock expires, and clears the failure count", async () => {
    for (let i = 0; i < FREE_FAILURES; i += 1) {
      await signIn(OWNER.email, `wrong password ${i}`, { ip: `198.51.100.${i}` });
    }
    await db.loginThrottle.updateMany({ data: { lockedUntil: new Date(Date.now() - 1000) } });
    const response = await signIn(OWNER.email, OWNER.password, { ip: "198.51.100.50" });
    expect(response.status).toBe(200);
    expect(await db.loginThrottle.count()).toBe(0);
  });

  it("records failures and successes in the audit log without the email or password", async () => {
    await signIn(OWNER.email, "wrong password here");
    await signIn(OWNER.email, OWNER.password);
    const events = await db.auditEvent.findMany({ orderBy: { at: "asc" } });
    const actions = events.map((event) => event.action);
    expect(actions).toContain("auth.sign_in_failed");
    expect(actions).toContain("auth.sign_in");
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(OWNER.email);
    expect(serialized).not.toContain(OWNER.password);
  });
});

describe("per-IP request rate limit", () => {
  it("returns 429 once one address exceeds 10 sign-in attempts a minute", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      // Distinct emails so the per-account lock never triggers.
      const response = await signIn(`person${i}@example.test`, "irrelevant password", {
        ip: "192.0.2.77",
      });
      statuses.push(response.status);
    }
    expect(statuses.slice(0, 10).every((status) => status === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
