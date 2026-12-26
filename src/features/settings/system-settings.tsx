"use client";

import { CircleAlert, CircleCheck, RefreshCw, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { useEdition } from "@/features/edition/edition.tsx";
import { WindowsSettings } from "@/features/settings/windows-settings.tsx";
import type { SystemStatusDto } from "@/shared/schemas/system.ts";
import {
  backupDriveSummary,
  backupSummary,
  diskSummary,
  lastAttemptSummary,
  migrationSummary,
  systemProblems,
} from "@/shared/system/status-text.ts";
import { formatBytes } from "@/shared/text/bytes.ts";

// Settings → System (P16-01, FND-026): what this server is running and whether it is healthy.
// Owner only; reading it changes nothing.

const TONE = {
  ok: { Icon: CircleCheck, className: "text-ink" },
  warn: { Icon: TriangleAlert, className: "text-warn" },
  danger: { Icon: CircleAlert, className: "text-danger" },
} as const;

const when = (iso: string) => new Date(iso).toLocaleString();

export function SystemSettings() {
  const edition = useEdition();
  const [status, setStatus] = useState<SystemStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // "5 hours ago" is measured from when the status was loaded.
  const [now, setNow] = useState(() => new Date());

  const load = useCallback(async () => {
    setBusy(true);
    try {
      setStatus(await apiFetch<SystemStatusDto>("/system"));
      setNow(new Date());
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, "The server's status couldn't be loaded."));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void load();
  }, [load]);

  const attempt = status === null ? null : lastAttemptSummary(status.backups, now);
  const drive = status === null ? null : backupDriveSummary(status.backups);

  return (
    <section aria-labelledby="system-heading" className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="system-heading" className="text-base font-semibold">
          System
        </h2>
        <Button variant="secondary" onClick={() => void load()} disabled={busy}>
          <RefreshCw size={16} aria-hidden />
          Check again
        </Button>
      </div>
      <p className="text-ink-muted">
        The version of PoiesisCodex on this {edition === "windows" ? "computer" : "server"}, the
        state of its database and storage, and its backups.
      </p>
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : status === null ? (
        <p className="text-ink-muted">Checking…</p>
      ) : (
        <>
          <ul aria-label="Status" className="flex flex-col gap-1">
            {systemProblems(status, now, edition).map((line) => {
              const { Icon, className } = TONE[line.tone];
              return (
                <li key={line.text} className={`flex items-start gap-2 ${className}`}>
                  <Icon size={18} aria-hidden className="mt-0.5 shrink-0" />
                  <span>{line.text}</span>
                </li>
              );
            })}
          </ul>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-[max-content_1fr]">
            <Row term="Version" value={status.app.version} />
            <Row term="Running since" value={when(status.app.startedAt)} />
            <Row term="Node.js" value={status.app.nodeVersion} />
            <Row
              term="Database"
              value={
                status.database.state === "fail"
                  ? "Not reachable"
                  : `PostgreSQL ${status.database.serverVersion ?? "(version unknown)"}`
              }
            />
            <Row
              term="Database size"
              value={
                status.database.sizeBytes === null
                  ? "Unknown"
                  : formatBytes(status.database.sizeBytes)
              }
            />
            <Row term="Database updates" value={migrationSummary(status.migrations)} />
            <Row
              term="Latest update"
              value={
                status.migrations.latest
                  ? `${status.migrations.latest.name}, ${when(status.migrations.latest.appliedAt)}`
                  : "None"
              }
            />
            <Row term="Disk space for files" value={diskSummary(status.disk)} />
            <Row term="Last backup" value={backupSummary(status.backups, now)} />
            {attempt === null ? null : <Row term="Last attempt" value={attempt} />}
            {drive === null ? null : <Row term="Backup drive" value={drive} />}
          </dl>
        </>
      )}
      {edition === "windows" ? <WindowsSettings /> : null}
    </section>
  );
}

function Row({ term, value }: { term: string; value: string }) {
  return (
    <>
      <dt className="text-ink-muted">{term}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </>
  );
}
