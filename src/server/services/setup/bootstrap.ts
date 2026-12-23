import "server-only";
import { hashPassword } from "better-auth/crypto";
import { recordAudit } from "@/server/audit/audit.ts";
import { hashSetupToken } from "@/server/auth/setup-token-hash.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { OwnerSetupInput } from "@/shared/schemas/setup.ts";

// One-time owner bootstrap (FND-005). There is no default account and no public sign-up:
// the owner runs `pnpm owner:setup-token` on the host, which stores a hash of a short-lived
// random token, then completes this flow in the browser with that token.

const BOOTSTRAP_LOCK = "poiesis.owner-bootstrap";

export async function isSetupComplete(client: Db): Promise<boolean> {
  return (await client.user.count({ where: { role: "owner" } })) > 0;
}

export async function bootstrapOwner(
  client: Db,
  input: OwnerSetupInput,
  context: { requestId?: string; now?: Date } = {},
): Promise<{ userId: string; workspaceId: string }> {
  const now = context.now ?? new Date();
  // Hash outside the transaction: scrypt is deliberately slow.
  const passwordHash = await hashPassword(input.password);
  const tokenHash = hashSetupToken(input.token);

  const result = await client.$transaction(async (tx) => {
    // Serialise concurrent attempts; the partial unique index on owner role is the backstop.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${BOOTSTRAP_LOCK}))`;

    if ((await tx.user.count({ where: { role: "owner" } })) > 0) {
      throw new ApiError("conflict", "Setup is already complete. Sign in instead.");
    }

    const token = await tx.ownerSetupToken.findUnique({ where: { tokenHash } });
    if (!token || token.usedAt !== null || token.expiresAt <= now) {
      return { rejected: true as const };
    }

    // Spend this token and any other outstanding ones.
    await tx.ownerSetupToken.updateMany({ where: { usedAt: null }, data: { usedAt: now } });

    const userId = newId();
    const workspaceId = newId();
    await tx.user.create({
      data: {
        id: userId,
        name: input.name.trim(),
        email: input.email.trim(),
        emailVerified: false,
        role: "owner",
      },
    });
    await tx.account.create({
      data: {
        id: newId(),
        accountId: userId,
        providerId: "credential",
        userId,
        password: passwordHash,
      },
    });
    await tx.userPreference.create({ data: { userId } });
    await tx.workspace.create({ data: { id: workspaceId, name: "My workspace", ownerId: userId } });
    await tx.membership.create({
      data: { id: newId(), workspaceId, userId, role: "owner" },
    });
    await recordAudit(tx, {
      actorId: userId,
      action: "owner.bootstrap",
      objectType: "workspace",
      objectId: workspaceId,
      ...(context.requestId ? { requestId: context.requestId } : {}),
    });
    return { rejected: false as const, userId, workspaceId };
  });

  if (result.rejected) {
    await recordAudit(client, {
      actorId: null,
      action: "setup.token_rejected",
      ...(context.requestId ? { requestId: context.requestId } : {}),
    });
    throw new ApiError(
      "invalid_request",
      "That setup token is not valid or has expired. Run `pnpm owner:setup-token` on the server for a new one.",
    );
  }
  return { userId: result.userId, workspaceId: result.workspaceId };
}
