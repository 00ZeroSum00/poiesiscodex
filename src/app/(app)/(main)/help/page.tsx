import { HelpView } from "@/features/help/help-view.tsx";
import { requireActor } from "@/server/auth/page-session.ts";

export const metadata = { title: "Help" };

export default async function HelpPage() {
  await requireActor();
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6">
      <h1 className="mb-2 text-title font-semibold">Help</h1>
      <p className="mb-6 max-w-2xl text-ink-muted">
        How PoiesisCodex works, from the user guide. Everything here works without an internet
        connection.
      </p>
      <HelpView />
    </div>
  );
}
