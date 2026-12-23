import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { getActor } from "@/server/auth/session.ts";
import type { Actor } from "@/server/permissions/index.ts";

/** The signed-in actor for the current page request (memoised per request). */
export const currentActor = cache(async (): Promise<Actor | null> => getActor(await headers()));

/**
 * Pages and server components that read data call this themselves rather than relying on a
 * parent layout, because layouts are not re-run on client-side navigation.
 */
export async function requireActor(): Promise<Actor> {
  const actor = await currentActor();
  if (!actor) redirect("/sign-in");
  return actor;
}
