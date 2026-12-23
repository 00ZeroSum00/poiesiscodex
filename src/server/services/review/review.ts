import "server-only";
import type { Db } from "@/server/db/client.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { novelMatrix } from "@/server/services/codex/matrix.ts";
import { getStructure } from "@/server/services/structure/structure.ts";
import type { ReviewDto } from "@/shared/schemas/review.ts";

// Review data (REV-001…007, ADR-102). A fixed number of queries whatever the manuscript size:
// the structure read (stored word counts, labels, POV, references), the Matrix read (entries
// and grouped mention counts) and the mention index state. Prose is never read here.

/** A source pending for longer than this is reported as stale (as in the Codex mentions tab). */
const STALE_MS = 5 * 60 * 1000;

export async function novelReview(
  client: Db,
  actor: Actor,
  novelId: string,
  now = new Date(),
): Promise<ReviewDto> {
  // getStructure checks read access first; the others run after it.
  const structure = await getStructure(client, actor, novelId);
  const [matrix, sources] = await Promise.all([
    novelMatrix(client, actor, novelId),
    client.mentionSource.findMany({
      where: { novelId, sourceType: "scene", state: { in: ["pending", "failed"] } },
      select: { sourceId: true, state: true, updatedAt: true },
    }),
  ]);
  const active = new Set(
    structure.acts.flatMap((act) =>
      act.chapters.flatMap((chapter) => chapter.scenes.map((scene) => scene.id)),
    ),
  );
  const open = sources.filter((source) => active.has(source.sourceId));
  return {
    structure,
    entries: matrix.entries,
    cells: matrix.cells,
    index: {
      pending: open.filter((s) => s.state === "pending").length,
      failed: open.filter((s) => s.state === "failed").length,
      stale: open.filter(
        (s) => s.state === "pending" && s.updatedAt.getTime() < now.getTime() - STALE_MS,
      ).length,
      sceneIds: open.map((s) => s.sourceId),
    },
  };
}
