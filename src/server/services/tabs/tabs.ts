import "server-only";
import type { Db } from "@/server/db/client.ts";
import { can, type Actor } from "@/server/permissions/index.ts";
import { novelContext, visibleFrom } from "@/server/services/codex/common.ts";
import { tabKey, type TabInfoDto, type TabItem, type TabKind } from "@/shared/tabs.ts";

// Titles and state of an author's working tabs (UI-016, ADR-151). Only what this author may
// open from this novel is named; anything else is reported as gone, exactly like a deleted
// item, so an id from elsewhere reveals nothing.

export async function lookUpTabs(
  client: Db,
  actor: Actor,
  novelId: string,
  items: TabItem[],
): Promise<TabInfoDto[]> {
  const novel = await novelContext(client, actor, novelId, "library.read");
  const ids = (kind: TabKind) => items.filter((item) => item.kind === kind).map((item) => item.id);
  const visible = { workspaceId: novel.workspaceId, ...visibleFrom(novel) };
  const chats = can(actor, "ai.use", { type: "workspace", id: novel.workspaceId });
  const [scenes, entries, musings, threads] = await Promise.all([
    client.scene.findMany({
      where: { id: { in: ids("scene") }, novelId: novel.id },
      select: {
        id: true,
        title: true,
        archivedAt: true,
        chapter: {
          select: { title: true, archivedAt: true, act: { select: { archivedAt: true } } },
        },
      },
    }),
    client.codexEntry.findMany({
      where: { id: { in: ids("entry") }, ...visible },
      select: { id: true, name: true, archivedAt: true, deletedAt: true },
    }),
    client.snippet.findMany({
      where: { id: { in: ids("musing") }, ...visible },
      select: { id: true, title: true, archivedAt: true, deletedAt: true },
    }),
    chats
      ? client.chatThread.findMany({
          where: {
            id: { in: ids("chat") },
            novelId: novel.id,
            workspaceId: novel.workspaceId,
            userId: actor.userId,
          },
          select: { id: true, title: true, archivedAt: true },
        })
      : [],
  ]);

  const found = new Map<string, TabInfoDto>();
  const add = (info: TabInfoDto) => found.set(tabKey(info), info);
  for (const row of scenes) {
    const archived =
      row.archivedAt !== null ||
      row.chapter.archivedAt !== null ||
      row.chapter.act.archivedAt !== null;
    add({
      kind: "scene",
      id: row.id,
      title: row.title,
      detail: row.chapter.title,
      archived,
      // An archived scene isn't in the manuscript, so Write can't show it.
      closed: archived ? "archived" : null,
    });
  }
  const shared = (kind: TabKind, title: string, row: (typeof entries | typeof musings)[number]) =>
    add({
      kind,
      id: row.id,
      title,
      detail: "",
      archived: row.archivedAt !== null,
      closed: row.deletedAt ? "trash" : null,
    });
  for (const row of entries) shared("entry", row.name, row);
  for (const row of musings) shared("musing", row.title, row);
  for (const row of threads)
    add({
      kind: "chat",
      id: row.id,
      title: row.title,
      detail: "",
      archived: row.archivedAt !== null,
      closed: null,
    });
  return items.map(
    (item) =>
      found.get(tabKey(item)) ?? {
        kind: item.kind,
        id: item.id,
        title: "",
        detail: "",
        archived: false,
        closed: "gone",
      },
  );
}
