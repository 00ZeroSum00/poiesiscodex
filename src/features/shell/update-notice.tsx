"use client";

import { ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { desktopBridge, useUpdates } from "@/features/edition/edition.tsx";

/** Says that there is a newer version (Windows edition only). Nothing is installed by itself. */
export function UpdateNotice() {
  const updates = useUpdates();
  if (!updates?.newer || updates.put) return null;
  return (
    <section
      role="status"
      aria-label="New version"
      className="fixed right-4 bottom-12 z-40 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-3 rounded-[var(--radius-panel)] border border-l-4 border-rule border-l-info bg-paper p-4 shadow-float"
    >
      <div>
        <p className="font-medium">PoiesisCodex {updates.newer} is available</p>
        <p className="text-ink-muted">
          You have {updates.installed}. Update whenever it suits you.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="primary"
          icon={<ExternalLink size={16} aria-hidden />}
          onClick={() => void desktopBridge()?.openDownloadPage()}
        >
          Open download page
        </Button>
        <Button variant="ghost" onClick={() => void desktopBridge()?.updateLater()}>
          Not now
        </Button>
      </div>
    </section>
  );
}
