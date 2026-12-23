import { describe, expect, it } from "vitest";
import { sanitizeAuditMetadata } from "@/server/audit/audit.ts";
import { generateSetupToken, hashSetupToken } from "@/server/auth/setup-token-hash.ts";
import {
  BASE_LOCK_SECONDS,
  FREE_FAILURES,
  MAX_LOCK_SECONDS,
  lockSecondsFor,
  throttleKey,
} from "@/server/auth/throttle.ts";
import { ApiError } from "@/server/http/errors.ts";
import { isAllowedOrigin, isSafeMethod } from "@/server/http/origin.ts";
import { assertCan, can, type Actor } from "@/server/permissions/index.ts";
import { buildCsp } from "@/proxy.ts";

const owner: Actor = {
  userId: "u-owner",
  role: "owner",
  sessionId: "s1",
  workspace: { id: "w1", role: "owner" },
};
const viewer: Actor = {
  userId: "u-viewer",
  role: "member",
  sessionId: "s2",
  workspace: { id: "w1", role: "viewer" },
};
const outsider: Actor = { userId: "u-out", role: "member", sessionId: "s3", workspace: null };

describe("permissions (FND-009)", () => {
  it("users may only read and change their own account and preferences", () => {
    for (const action of [
      "user.read",
      "user.update",
      "preferences.read",
      "preferences.update",
    ] as const) {
      expect(can(owner, action, { type: "user", id: "u-owner" })).toBe(true);
      expect(can(owner, action, { type: "user", id: "u-viewer" })).toBe(false);
    }
  });

  it("workspace access requires membership; updates require owner or editor", () => {
    expect(can(owner, "workspace.update", { type: "workspace", id: "w1" })).toBe(true);
    expect(can(viewer, "workspace.read", { type: "workspace", id: "w1" })).toBe(true);
    expect(can(viewer, "workspace.update", { type: "workspace", id: "w1" })).toBe(false);
    expect(can(owner, "workspace.read", { type: "workspace", id: "w2" })).toBe(false);
    expect(can(outsider, "workspace.read", { type: "workspace", id: "w1" })).toBe(false);
  });

  it("only the workspace owner may read the audit log", () => {
    expect(can(owner, "audit.read", { type: "workspace", id: "w1" })).toBe(true);
    expect(can(viewer, "audit.read", { type: "workspace", id: "w1" })).toBe(false);
  });

  it("only the instance owner in their own workspace may read the server's status", () => {
    expect(can(owner, "system.read", { type: "workspace", id: "w1" })).toBe(true);
    expect(can(owner, "system.read", { type: "workspace", id: "w2" })).toBe(false);
    expect(can(viewer, "system.read", { type: "workspace", id: "w1" })).toBe(false);
    // A workspace owner who is not the instance owner sees nothing of the server.
    const memberOwner: Actor = { ...viewer, workspace: { id: "w1", role: "owner" } };
    expect(can(memberOwner, "system.read", { type: "workspace", id: "w1" })).toBe(false);
    expect(can(outsider, "system.read", { type: "workspace", id: "w1" })).toBe(false);
  });

  it("a denied action surfaces as 404, never 403, so existence does not leak", () => {
    try {
      assertCan(outsider, "workspace.read", { type: "workspace", id: "w1" });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(404);
    }
  });

  it("a resource of the wrong type never matches", () => {
    expect(can(owner, "user.read", { type: "workspace", id: "u-owner" })).toBe(false);
    expect(can(owner, "workspace.read", { type: "user", id: "w1" })).toBe(false);
  });
});

describe("login lockout backoff (FND-008)", () => {
  it(`allows ${FREE_FAILURES - 1} failures without a lock`, () => {
    for (let failures = 0; failures < FREE_FAILURES; failures += 1) {
      expect(lockSecondsFor(failures)).toBe(0);
    }
  });

  it("doubles the lock for each further failure, capped at 15 minutes", () => {
    expect(lockSecondsFor(FREE_FAILURES)).toBe(BASE_LOCK_SECONDS);
    expect(lockSecondsFor(FREE_FAILURES + 1)).toBe(BASE_LOCK_SECONDS * 2);
    expect(lockSecondsFor(FREE_FAILURES + 2)).toBe(BASE_LOCK_SECONDS * 4);
    expect(lockSecondsFor(FREE_FAILURES + 50)).toBe(MAX_LOCK_SECONDS);
  });

  it("keys on a hash of the normalised email", () => {
    expect(throttleKey(" Owner@Example.TEST ")).toBe(throttleKey("owner@example.test"));
    expect(throttleKey("owner@example.test")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("audit metadata filter (FND-017)", () => {
  it("accepts short primitive values", () => {
    expect(sanitizeAuditMetadata({ failures: 3, locked: true, reason: "expired" })).toEqual({
      failures: 3,
      locked: true,
      reason: "expired",
    });
  });

  it.each([
    "password",
    "newPassword",
    "token",
    "apiKey",
    "sessionCookie",
    "content",
    "sceneText",
    "prompt",
    "email",
  ])("rejects the key %s", (key) => {
    expect(() => sanitizeAuditMetadata({ [key]: "x" })).toThrow(/not allowed/);
  });

  it("rejects long strings and nested objects", () => {
    expect(() => sanitizeAuditMetadata({ reason: "x".repeat(201) })).toThrow(/too long/);
    expect(() =>
      sanitizeAuditMetadata({ reason: { nested: true } } as unknown as Record<string, string>),
    ).toThrow(/primitive/);
  });
});

describe("setup tokens", () => {
  it("are 43-character base64url strings with distinct hashes", () => {
    const a = generateSetupToken();
    const b = generateSetupToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    expect(hashSetupToken(a)).not.toBe(hashSetupToken(b));
    expect(hashSetupToken(` ${a} `)).toBe(hashSetupToken(a));
  });
});

describe("origin rule (FND-007)", () => {
  const origin = "http://localhost:3210";
  it("allows only the exact app origin", () => {
    expect(isAllowedOrigin(new Headers({ origin }), origin)).toBe(true);
    expect(isAllowedOrigin(new Headers({ origin: "http://localhost:3211" }), origin)).toBe(false);
    expect(isAllowedOrigin(new Headers({ origin: "null" }), origin)).toBe(false);
    expect(
      isAllowedOrigin(new Headers({ origin: "http://localhost:3210.evil.example" }), origin),
    ).toBe(false);
  });

  it("without Origin, requires same-origin fetch metadata", () => {
    expect(isAllowedOrigin(new Headers({ "sec-fetch-site": "same-origin" }), origin)).toBe(true);
    expect(isAllowedOrigin(new Headers({ "sec-fetch-site": "cross-site" }), origin)).toBe(false);
    expect(isAllowedOrigin(new Headers(), origin)).toBe(false);
  });

  it("treats GET, HEAD and OPTIONS as safe", () => {
    expect(isSafeMethod("get")).toBe(true);
    expect(isSafeMethod("POST")).toBe(false);
    expect(isSafeMethod("PATCH")).toBe(false);
  });
});

describe("content security policy (FND-013)", () => {
  const csp = buildCsp("abc123", false);
  it("allows scripts only by nonce and loads nothing from other origins", () => {
    expect(csp).toContain("script-src 'self' 'nonce-abc123' 'strict-dynamic'");
    expect(csp).not.toContain("unsafe-eval");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/https?:\/\//);
  });

  it("adds eval and websockets only in development (React debugging and hot reload)", () => {
    const dev = buildCsp("abc123", true);
    expect(dev).toContain("'unsafe-eval'");
    expect(dev).toContain("ws:");
  });
});
