import { ResearchReader } from "@/features/research/research-reader.tsx";
import { requireActor } from "@/server/auth/page-session.ts";

export const metadata = { title: "Research" };

/** The extracted text of a research document, by page or section (ADR-123). */
export default async function ResearchReaderPage({
  params,
  searchParams,
}: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ at?: string }>;
}) {
  await requireActor();
  const { documentId } = await params;
  const { at } = await searchParams;
  const start = Number.parseInt(at ?? "", 10);
  return (
    <ResearchReader
      documentId={documentId}
      at={Number.isFinite(start) && start >= 0 ? start : null}
    />
  );
}
