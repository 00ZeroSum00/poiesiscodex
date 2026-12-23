import "server-only";
import type { Db } from "@/server/db/client.ts";
import { readDoc } from "@/shared/editor/schema.ts";
import { docSearchText } from "@/shared/text/search.ts";

// Fills SceneContent.searchText for rows saved before Phase 6 (ADR-073). Each pass handles
// a batch; the maintenance sweep calls it until nothing is left. Unreadable prose gets an
// empty search text (it is not searchable until it is recovered and saved again).

export async function backfillSearchText(client: Db, batch = 200, maxRows = 5000): Promise<number> {
  let done = 0;
  while (done < maxRows) {
    const rows = await client.sceneContent.findMany({
      where: { searchText: null },
      select: { sceneId: true, doc: true, schemaVersion: true, version: true },
      take: batch,
    });
    if (rows.length === 0) break;
    for (const row of rows) {
      const read = readDoc(row.doc, row.schemaVersion);
      // Only if nobody saved in between (that save wrote its own search text).
      await client.sceneContent.updateMany({
        where: { sceneId: row.sceneId, version: row.version, searchText: null },
        data: { searchText: read.ok ? docSearchText(read.doc) : "" },
      });
    }
    done += rows.length;
  }
  return done;
}
