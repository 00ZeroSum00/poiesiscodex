import type { ReactNode } from "react";
import { AppShell } from "@/features/shell/app-shell.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { db } from "@/server/db/client.ts";

export default async function MainLayout({ children }: { children: ReactNode }) {
  const actor = await requireActor();
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.userId },
    select: { name: true, email: true },
  });
  return <AppShell user={user}>{children}</AppShell>;
}
