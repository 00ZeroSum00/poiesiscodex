import "server-only";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { recordAudit } from "@/server/audit/audit.ts";
import { PASSWORD_RESET_IDENTIFIER, hashResetToken } from "@/server/auth/setup-token-hash.ts";
import {
  checkLoginThrottle,
  clearLoginFailures,
  recordLoginFailure,
} from "@/server/auth/throttle.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import type { PasswordChangeInput, PasswordResetInput } from "@/shared/schemas/password.ts";

// Changing and resetting a password (P18-02, ADR-142). A change needs the current password;
// a reset needs a one-time token that only a command on this computer can issue. Passwords
// and tokens are never logged or audited.

/**
 * Changes the signed-in user's password and signs out their other browsers. Wrong tries count
 * toward the same per-account lockout as signing in (FND-008).
 */
export async function changePassword(
  client: Db,
  session: { userId: string; sessionId: string },
  input: PasswordChangeInput,
  context: { requestId?: string } = {},
): Promise<{ signedOut: number }> {
  const requestId = context.requestId;
  const account = await client.account.findFirst({
    where: { userId: session.userId, providerId: "credential" },
    select: { id: true, password: true, user: { select: { email: true } } },
  });
  if (!account?.password) throw new ApiError("not_found", "Not found.");
  const { email } = account.user;

  const throttle = await checkLoginThrottle(client, email);
  if (throttle.locked) {
    throw new ApiError(
      "rate_limited",
      `Too many wrong passwords. Try again in ${String(throttle.retryAfterSeconds)} seconds.`,
      { headers: { "Retry-After": String(throttle.retryAfterSeconds) } },
    );
  }
  if (!(await verifyPassword({ hash: account.password, password: input.currentPassword }))) {
    const { failures, lockedUntil } = await recordLoginFailure(client, email);
    await recordAudit(client, {
      actorId: session.userId,
      action: "auth.password_change_refused",
      requestId,
      metadata: { failures, locked: lockedUntil !== null },
    });
    throw new ApiError("invalid_request", "The current password is incorrect.", {
      details: {
        issues: [{ path: "currentPassword", message: "The current password is incorrect." }],
      },
    });
  }

  // Hash outside the transaction: scrypt is deliberately slow.
  const password = await hashPassword(input.newPassword);
  const signedOut = await client.$transaction(async (tx) => {
    // Only if nothing changed it since it was checked.
    const updated = await tx.account.updateMany({
      where: { id: account.id, password: account.password },
      data: { password },
    });
    if (updated.count !== 1) {
      throw new ApiError("conflict", "The password was just changed elsewhere. Try again.");
    }
    const others = await tx.session.deleteMany({
      where: { userId: session.userId, id: { not: session.sessionId } },
    });
    await tx.verification.deleteMany({ where: { identifier: PASSWORD_RESET_IDENTIFIER } });
    await recordAudit(tx, {
      actorId: session.userId,
      action: "auth.password_changed",
      requestId,
      metadata: { signedOut: others.count },
    });
    return others.count;
  });
  await clearLoginFailures(client, email);
  return { signedOut };
}

/** Sets the owner's password with a one-time reset token, and ends every session. */
export async function resetOwnerPassword(
  client: Db,
  input: PasswordResetInput,
  context: { requestId?: string; now?: Date } = {},
): Promise<void> {
  const now = context.now ?? new Date();
  const requestId = context.requestId;
  const valid = {
    identifier: PASSWORD_RESET_IDENTIFIER,
    value: hashResetToken(input.token),
    expiresAt: { gt: now },
  };
  const refuse = async (): Promise<never> => {
    await recordAudit(client, { actorId: null, action: "auth.password_reset_refused", requestId });
    throw new ApiError(
      "invalid_request",
      "This reset link is not valid, was already used or has expired. Run the reset command again for a new one.",
    );
  };
  // Checked before the slow hash, so guesses cost the server nothing.
  if ((await client.verification.count({ where: valid })) === 0) return refuse();

  const password = await hashPassword(input.newPassword);
  const email = await client.$transaction(async (tx) => {
    // Deleting the row spends the token: of two simultaneous uses only one finds it.
    const spent = await tx.verification.deleteMany({ where: valid });
    if (spent.count === 0) return null;
    const owner = await tx.user.findFirst({
      where: { role: "owner" },
      select: { id: true, email: true },
    });
    if (!owner) return null;
    const updated = await tx.account.updateMany({
      where: { userId: owner.id, providerId: "credential" },
      data: { password },
    });
    if (updated.count !== 1) throw new Error("the owner has no password account");
    const sessions = await tx.session.deleteMany({ where: { userId: owner.id } });
    await recordAudit(tx, {
      actorId: owner.id,
      action: "auth.password_reset",
      requestId,
      metadata: { signedOut: sessions.count },
    });
    return owner.email;
  });
  if (email === null) return refuse();
  await clearLoginFailures(client, email);
}
