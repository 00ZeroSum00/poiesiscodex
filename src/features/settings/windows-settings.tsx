"use client";

import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { desktopBridge, useUpdates } from "@/features/edition/edition.tsx";

// Part of Settings → System in the Windows edition (P20-06).

const CHOICES = [
  { call: "checkSpelling", label: "Check spelling while I write (English, US)" },
  { call: "startWithWindows", label: "Open PoiesisCodex when I sign in to Windows" },
] as const;
type Call = (typeof CHOICES)[number]["call"];

export function WindowsSettings() {
  /** Missing until known; null where the program isn't installed. */
  const [now, setNow] = useState<Partial<Record<Call, boolean | null>>>({});
  const updates = useUpdates();
  const toast = useToast();

  useEffect(() => {
    const bridge = desktopBridge();
    for (const { call } of CHOICES)
      bridge?.[call]().then(
        (on) => {
          setNow((before) => ({ ...before, [call]: on }));
        },
        () => undefined,
      );
  }, []);

  const change = async (call: Call, wanted: boolean) => {
    const on = await desktopBridge()
      ?.[call](wanted)
      .catch(() => undefined);
    if (on !== undefined) setNow((before) => ({ ...before, [call]: on }));
    if (on !== wanted) toast.show({ title: "That couldn't be changed", tone: "danger" });
  };

  return (
    <div className="flex flex-col items-start gap-3 border-t border-line pt-4">
      <h3 className="font-semibold">On this computer</h3>
      {CHOICES.map(({ call, label }) => {
        const on = now[call];
        return typeof on === "boolean" ? (
          <label key={call} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={on}
              onChange={(event) => void change(call, event.target.checked)}
              className="size-4 accent-[var(--accent)]"
            />
            {label}
          </label>
        ) : null;
      })}
      {updates ? (
        <div className="flex max-w-prose flex-col gap-1">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={updates.on}
              aria-describedby="updates-what"
              onChange={(event) => {
                void desktopBridge()
                  ?.updates(event.target.checked)
                  .catch(() => {
                    toast.show({ title: "That couldn't be changed", tone: "danger" });
                  });
              }}
              className="size-4 accent-[var(--accent)]"
            />
            Tell me when there is a new version
          </label>
          <p id="updates-what" className="text-ink-muted">
            Once a day, and each time it opens, PoiesisCodex reads the newest version number from
            poiesiscodex.com. It sends nothing about you, your books or this computer; like any
            website, that one sees your internet address. Nothing is installed by itself.
          </p>
          {updates.newer ? (
            <p>
              Version {updates.newer} is available.{" "}
              <button
                type="button"
                className="underline"
                onClick={() => void desktopBridge()?.openDownloadPage()}
              >
                Open download page
              </button>
            </p>
          ) : null}
        </div>
      ) : null}
      <Button
        variant="secondary"
        onClick={() => {
          void desktopBridge()
            ?.openLicences()
            .then((opened) => {
              if (!opened) toast.show({ title: "The licences couldn't be opened", tone: "danger" });
            });
        }}
      >
        <FileText size={16} aria-hidden />
        Licences and notices
      </Button>
    </div>
  );
}
