"use client";

import { useState } from "react";
import { Tabs } from "@/components/ui/tabs.tsx";
import { AiSettings } from "@/features/ai/ai-settings.tsx";
import { useEdition } from "@/features/edition/edition.tsx";
import { AppearanceSettings } from "@/features/settings/appearance-settings.tsx";
import { FilesSettings } from "@/features/settings/files-settings.tsx";
import { PasswordSettings } from "@/features/settings/password-settings.tsx";
import { PinSettings } from "@/features/settings/pin-settings.tsx";
import { SessionSettings } from "@/features/settings/session-settings.tsx";
import { StorageSettings } from "@/features/settings/storage-settings.tsx";
import { SystemSettings } from "@/features/settings/system-settings.tsx";

function AccountSettings() {
  /** Reloads the list of signed-in browsers after a password change. */
  const [changes, setChanges] = useState(0);
  return (
    <div className="flex flex-col gap-8">
      <PasswordSettings
        onChanged={() => {
          setChanges((n) => n + 1);
        }}
      />
      <SessionSettings key={changes} />
    </div>
  );
}

export function SettingsTabs({
  canManageAi,
  isOwner,
}: {
  canManageAi: boolean;
  /** The instance owner: sees the server's status (P16-01). */
  isOwner: boolean;
}) {
  const inWindowsProgram = useEdition() === "windows";
  return (
    <Tabs
      label="Settings sections"
      tabs={[
        { value: "appearance", label: "Appearance", content: <AppearanceSettings /> },
        { value: "ai", label: "AI models", content: <AiSettings canManage={canManageAi} /> },
        ...(inWindowsProgram
          ? [
              { value: "files", label: "Your files", content: <FilesSettings /> },
              { value: "pin", label: "PIN and lock", content: <PinSettings /> },
            ]
          : [{ value: "sessions", label: "Password and sessions", content: <AccountSettings /> }]),
        {
          value: "storage",
          label: "Storage",
          content: <StorageSettings canManage={canManageAi} />,
        },
        ...(isOwner ? [{ value: "system", label: "System", content: <SystemSettings /> }] : []),
      ]}
    />
  );
}
