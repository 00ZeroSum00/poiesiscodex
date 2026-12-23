import "server-only";
import { createHash } from "node:crypto";
import type { Db } from "@/server/db/client.ts";

// Per-account sign-in lockout with exponential backoff (FND-008). Complements Better Auth's
// per-IP rate limit: this one keys on the account being attacked, so it still works when
// every request appears to come from the same address (no reverse proxy on a LAN).

export const FREE_FAILURES = 5;
export const BASE_LOCK_SECONDS = 30;
export const MAX_LOCK_SECONDS = 15 * 60;
/** Failures older than this are forgotten before counting a new one. */
export const FAILURE_MEMORY_SECONDS = 60 * 60;

export function throttleKey(email: string): string {
  const normalized = email.normalize("NFC").trim().toLowerCase();
  return createHash("sha256").update(`poiesis-login:${normalized}`).digest("hex");
}

/** Seconds the account is locked after `failures` consecutive failures (0 = not locked). */
export function lockSecondsFor(failures: number): number {
  if (failures < FREE_FAILURES) return 0;
  const exponent = failures - FREE_FAILURES;
  return Math.min(BASE_LOCK_SECONDS * 2 ** exponent, MAX_LOCK_SECONDS);
}

export type ThrottleStatus = { locked: false } | { locked: true; retryAfterSeconds: number };

export async function checkLoginThrottle(
  client: Db,
  email: string,
  now: Date = new Date(),
): Promise<ThrottleStatus> {
  const row = await client.loginThrottle.findUnique({ where: { key: throttleKey(email) } });
  if (!row?.lockedUntil || row.lockedUntil <= now) return { locked: false };
  return {
    locked: true,
    retryAfterSeconds: Math.max(1, Math.ceil((row.lockedUntil.getTime() - now.getTime()) / 1000)),
  };
}

export async function recordLoginFailure(
  client: Db,
  email: string,
  now: Date = new Date(),
): Promise<{ failures: number; lockedUntil: Date | null }> {
  const key = throttleKey(email);
  return client.$transaction(async (tx) => {
    // Row lock so concurrent failures are all counted.
    await tx.$executeRaw`INSERT INTO "LoginThrottle" ("key", "failures", "updatedAt")
      VALUES (${key}, 0, ${now}) ON CONFLICT ("key") DO NOTHING`;
    const rows = await tx.$queryRaw<{ failures: number; lastFailureAt: Date | null }[]>`
      SELECT "failures", "lastFailureAt" FROM "LoginThrottle" WHERE "key" = ${key} FOR UPDATE`;
    const current = rows[0];
    const stale =
      current?.lastFailureAt !== null &&
      current?.lastFailureAt !== undefined &&
      now.getTime() - current.lastFailureAt.getTime() > FAILURE_MEMORY_SECONDS * 1000;
    const failures = (stale ? 0 : (current?.failures ?? 0)) + 1;
    const lockSeconds = lockSecondsFor(failures);
    const lockedUntil = lockSeconds > 0 ? new Date(now.getTime() + lockSeconds * 1000) : null;
    await tx.loginThrottle.update({
      where: { key },
      data: { failures, lastFailureAt: now, lockedUntil },
    });
    return { failures, lockedUntil };
  });
}

export async function clearLoginFailures(client: Db, email: string): Promise<void> {
  await client.loginThrottle.deleteMany({ where: { key: throttleKey(email) } });
}
