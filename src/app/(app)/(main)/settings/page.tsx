import { SettingsTabs } from "@/features/settings/settings-tabs.tsx";
import { requireActor } from "@/server/auth/page-session.ts";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const actor = await requireActor();
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="mb-6 text-title font-semibold">Settings</h1>
      <SettingsTabs
        canManageAi={actor.workspace?.role === "owner"}
        isOwner={actor.role === "owner" && actor.workspace?.role === "owner"}
      />
    </div>
  );
}
