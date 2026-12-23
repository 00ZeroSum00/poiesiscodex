import "server-only";
import { auth } from "@/server/auth/auth.ts";
import { db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";

/** Resolves the signed-in actor from request headers, or null when there is no valid session. */
export async function getActor(headers: Headers): Promise<Actor | null> {
  const result = await auth.api.getSession({ headers });
  if (!result) return null;

  const user = await db.user.findUnique({
    where: { id: result.user.id },
    select: {
      id: true,
      role: true,
      memberships: {
        select: { workspaceId: true, role: true },
        orderBy: { createdAt: "asc" },
        take: 1,
      },
    },
  });
  if (!user) return null;

  const membership = user.memberships[0];
  return {
    userId: user.id,
    role: user.role,
    sessionId: result.session.id,
    workspace: membership ? { id: membership.workspaceId, role: membership.role } : null,
  };
}
