import "server-only";
import { cache } from "react";
import { db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { getNovel } from "@/server/services/library/novels.ts";
import type { NovelDto } from "@/shared/schemas/library.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The novel a project page is about, or null when it doesn't exist, belongs to another
 * workspace or is in the trash (all look the same: not found). Memoised per request so the
 * layout and the page share one lookup.
 */
export const loadProject = cache(async (actor: Actor, id: string): Promise<NovelDto | null> => {
  if (!UUID.test(id)) return null;
  try {
    const novel = await getNovel(db, actor, id);
    return novel.deletedAt ? null : novel;
  } catch (error) {
    if (error instanceof ApiError && error.code === "not_found") return null;
    throw error;
  }
});
