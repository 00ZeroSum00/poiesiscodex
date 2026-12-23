import { WorkshopTabs } from "@/features/workshop/workshop-tabs.tsx";
import { requireActor } from "@/server/auth/page-session.ts";

export const metadata = { title: "Workshop" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function WorkshopPage({
  params,
  searchParams,
}: {
  params: Promise<{ novelId: string }>;
  /** `chat`, `message`, `archived`: a place in your chats, from an entry's Mentions tab. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireActor();
  const { novelId } = await params;
  const query = await searchParams;
  const id = (value: unknown) => (typeof value === "string" && UUID.test(value) ? value : null);
  const threadId = id(query.chat);
  const messageId = id(query.message);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <h1 className="text-title font-semibold">Workshop</h1>
      <p className="mt-1 mb-4 max-w-2xl text-ink-muted">
        Talk through your story with an AI model, or see exactly what a task would send. Every
        message is previewed first, local models are used unless you choose otherwise, and answers
        never change your manuscript or Codex.
      </p>
      <WorkshopTabs
        key={`${threadId ?? ""}:${messageId ?? ""}`}
        novelId={novelId}
        {...(threadId ? { open: { threadId, messageId, archived: query.archived === "1" } } : {})}
      />
    </div>
  );
}
