import { notFound } from "next/navigation";
import { SeriesPage } from "@/features/library/series-page.tsx";
import { requireActor } from "@/server/auth/page-session.ts";
import { db } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { can } from "@/server/permissions/index.ts";
import { getSeries } from "@/server/services/library/series.ts";

export const metadata = { title: "Series" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function SeriesRoute({ params }: { params: Promise<{ seriesId: string }> }) {
  const actor = await requireActor();
  const { seriesId } = await params;
  if (!UUID.test(seriesId)) notFound();
  const series = await getSeries(db, actor, seriesId).catch((error: unknown) => {
    if (error instanceof ApiError && error.code === "not_found") return null;
    throw error;
  });
  if (!series || series.deletedAt) notFound();
  const scope = { type: "workspace" as const, id: actor.workspace?.id ?? "" };
  const user = await db.user.findUniqueOrThrow({
    where: { id: actor.userId },
    select: { name: true },
  });
  return (
    <SeriesPage
      initial={series}
      canWrite={can(actor, "library.write", scope)}
      authorName={user.name}
    />
  );
}
