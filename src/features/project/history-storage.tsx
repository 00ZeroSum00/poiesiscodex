"use client";

import { ArchiveRestore, Download, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog } from "@/components/ui/dialog.tsx";
import { SelectField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { PurgeDialog } from "@/features/project/purge-dialog.tsx";
import type { PurgeTarget } from "@/shared/schemas/purge.ts";
import { CODEX_TYPE_LABEL } from "@/shared/schemas/codex.ts";
import {
  RETENTION_CHOICES,
  RETENTION_KEEP_NEWEST,
  type HistoryDto,
  type RetentionDays,
  type RetentionPreviewDto,
  type RevisionSummary,
} from "@/shared/schemas/history.ts";
import type { CodexType } from "@/shared/schemas/codex.ts";

// History and storage (RVN-004, RVN-006, ADR-111, ADR-112): revisions kept, archived items
// with restore, the import history with the original files, and the optional retention rule.

const KIND_LABEL: Record<RevisionSummary["kind"], string> = {
  scenes: "Scenes",
  entries: "Codex entries",
  snippets: "Musings",
};

const FORMAT_LABEL: Record<string, string> = {
  docx: "Word",
  html: "HTML",
  markdown: "Markdown",
  text: "Plain text",
};

const PATH = { act: "acts", chapter: "chapters", scene: "scenes" } as const;

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

const day = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export function HistoryStorage({ novelId, canWrite }: { novelId: string; canWrite: boolean }) {
  const toast = useToast();
  const [data, setData] = useState<HistoryDto | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [purging, setPurging] = useState<PurgeTarget | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiFetch<HistoryDto>(`/novels/${novelId}/history`));
      setFailed(null);
    } catch (error) {
      setFailed(errorMessage(error));
    }
  }, [novelId]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- first load of server data
    void load();
  }, [load]);

  const restore = async (label: string, run: () => Promise<unknown>) => {
    try {
      await run();
      toast.show({ title: "Restored", description: label });
    } catch (error) {
      toast.show({ title: "Couldn't restore", description: errorMessage(error), tone: "danger" });
    }
    await load();
  };

  if (failed) {
    return (
      <p role="alert" className="text-danger">
        {failed}
      </p>
    );
  }
  if (!data) return <p className="text-ink-muted">Loading history…</p>;
  const { archived, trash } = data;
  const trashEmpty = trash.entries.length + trash.snippets.length === 0;
  const nothingArchived =
    archived.structure.length +
      archived.entries.length +
      archived.snippets.length +
      archived.chats.length ===
    0;

  return (
    <div className="flex flex-col gap-6">
      <section aria-labelledby="history-revisions" className="flex flex-col gap-2">
        <h2 id="history-revisions" className="font-semibold">
          Revisions kept
        </h2>
        <p className="text-control text-ink-muted">
          Checkpoints and revisions you named are always kept, and so are the copies made before a
          restore, a split, a deletion, AI text or an import.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-control">
            <thead>
              <tr className="border-b border-rule">
                <th scope="col" className="py-1 pr-3 font-medium">
                  Kind
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Checkpoints and named
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Automatic
                </th>
                <th scope="col" className="py-1 pr-3 text-right font-medium">
                  Safety copies
                </th>
                <th scope="col" className="py-1 text-right font-medium">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {data.revisions.map((row) => (
                <tr key={row.kind} className="border-b border-rule last:border-0">
                  <th scope="row" className="py-1 pr-3 font-normal">
                    {KIND_LABEL[row.kind]}
                  </th>
                  <td className="py-1 pr-3 text-right tabular-nums">
                    {row.checkpoints.toLocaleString()}
                  </td>
                  <td className="py-1 pr-3 text-right tabular-nums">
                    {row.automatic.toLocaleString()}
                  </td>
                  <td className="py-1 pr-3 text-right tabular-nums">
                    {row.safety.toLocaleString()}
                  </td>
                  <td className="py-1 text-right tabular-nums">{row.total.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Retention data={data} onChanged={load} />

      <section aria-labelledby="history-archived" className="flex flex-col gap-2">
        <h2 id="history-archived" className="font-semibold">
          Archived
        </h2>
        {nothingArchived ? (
          <p className="text-ink-muted">Nothing in this novel is archived.</p>
        ) : (
          <ul aria-label="Archived items" className="flex flex-col divide-y divide-rule">
            {archived.structure.map((item) => (
              <ArchivedRow
                key={item.id}
                kind={`${item.kind[0]?.toUpperCase() ?? ""}${item.kind.slice(1)}`}
                name={item.title || `Untitled ${item.kind}`}
                when={item.archivedAt}
                note={
                  item.parent?.archived
                    ? `Its ${item.parent.kind} is archived too: restore it from Plan → Archive, where you can choose a new place.`
                    : undefined
                }
                {...(canWrite && !item.parent?.archived
                  ? {
                      onRestore: () =>
                        restore(item.title || item.kind, () =>
                          apiFetch(`/${PATH[item.kind]}/${item.id}/lifecycle`, {
                            method: "POST",
                            body: { action: "unarchive", expectedVersion: item.version },
                          }),
                        ),
                    }
                  : {})}
                {...(data.canPurge
                  ? {
                      onPurge: () => {
                        setPurging({ kind: item.kind, id: item.id });
                      },
                    }
                  : {})}
              />
            ))}
            {archived.entries.map((entry) => (
              <ArchivedRow
                key={entry.id}
                kind={`Codex: ${CODEX_TYPE_LABEL[entry.type as CodexType]}`}
                name={entry.name}
                when={entry.archivedAt}
                {...(canWrite
                  ? {
                      onRestore: () =>
                        restore(entry.name, () =>
                          apiFetch(`/codex/entries/${entry.id}/lifecycle`, {
                            method: "POST",
                            body: { action: "unarchive", expectedVersion: entry.version },
                          }),
                        ),
                    }
                  : {})}
              />
            ))}
            {archived.snippets.map((snippet) => (
              <ArchivedRow
                key={snippet.id}
                kind="Musing"
                name={snippet.title || "Untitled musing"}
                when={snippet.archivedAt}
                {...(canWrite
                  ? {
                      onRestore: () =>
                        restore(snippet.title || "Musing", () =>
                          apiFetch(`/snippets/${snippet.id}/lifecycle`, {
                            method: "POST",
                            body: { action: "unarchive", expectedVersion: snippet.version },
                          }),
                        ),
                    }
                  : {})}
              />
            ))}
            {archived.chats.map((chat) => (
              <ArchivedRow
                key={chat.id}
                kind="Workshop chat"
                name={chat.title || "Untitled chat"}
                when={chat.archivedAt}
                onRestore={() =>
                  restore(chat.title || "Chat", () =>
                    apiFetch(`/chat/threads/${chat.id}`, {
                      method: "PATCH",
                      body: { archived: false, expectedVersion: chat.version },
                    }),
                  )
                }
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="history-trash" className="flex flex-col gap-2">
        <h2 id="history-trash" className="font-semibold">
          Trash
        </h2>
        <p className="text-control text-ink-muted">
          Codex entries and musings in the trash are kept until you restore them or delete them
          permanently. Archived acts, chapters and scenes can be deleted permanently from the list
          above.
        </p>
        {trashEmpty ? (
          <p className="text-ink-muted">The trash is empty.</p>
        ) : (
          <ul aria-label="Items in the trash" className="flex flex-col divide-y divide-rule">
            {trash.entries.map((entry) => (
              <ArchivedRow
                key={entry.id}
                kind={`Codex: ${CODEX_TYPE_LABEL[entry.type as CodexType]}`}
                name={entry.name}
                when={entry.deletedAt}
                verb="Moved to the trash"
                {...(canWrite
                  ? {
                      onRestore: () =>
                        restore(entry.name, () =>
                          apiFetch(`/codex/entries/${entry.id}/lifecycle`, {
                            method: "POST",
                            body: { action: "restore", expectedVersion: entry.version },
                          }),
                        ),
                    }
                  : {})}
                {...(data.canPurge
                  ? {
                      onPurge: () => {
                        setPurging({ kind: "entry", id: entry.id });
                      },
                    }
                  : {})}
              />
            ))}
            {trash.snippets.map((snippet) => (
              <ArchivedRow
                key={snippet.id}
                kind="Musing"
                name={snippet.title || "Untitled musing"}
                when={snippet.deletedAt}
                verb="Moved to the trash"
                {...(canWrite
                  ? {
                      onRestore: () =>
                        restore(snippet.title || "Musing", () =>
                          apiFetch(`/snippets/${snippet.id}/lifecycle`, {
                            method: "POST",
                            body: { action: "restore", expectedVersion: snippet.version },
                          }),
                        ),
                    }
                  : {})}
                {...(data.canPurge
                  ? {
                      onPurge: () => {
                        setPurging({ kind: "snippet", id: snippet.id });
                      },
                    }
                  : {})}
              />
            ))}
          </ul>
        )}
      </section>

      <PurgeDialog
        target={purging}
        onClose={() => {
          setPurging(null);
        }}
        onDeleted={load}
      />

      <section aria-labelledby="history-imports" className="flex flex-col gap-2">
        <h2 id="history-imports" className="font-semibold">
          Imports
        </h2>
        {data.imports.length === 0 ? (
          <p className="text-ink-muted">
            No files have been imported. Import one from Plan → Import file.
          </p>
        ) : (
          <ul aria-label="Imported files" className="flex flex-col divide-y divide-rule">
            {data.imports.map((record) => (
              <li
                key={record.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{record.fileName}</p>
                  <p className="text-control text-ink-muted">
                    {FORMAT_LABEL[record.format] ?? record.format} · {day(record.createdAt)} ·{" "}
                    {plural(record.counts.chapters, "chapter", "chapters")},{" "}
                    {plural(record.counts.scenes, "scene", "scenes")},{" "}
                    {plural(record.counts.words, "word", "words")}
                  </p>
                </div>
                <a
                  href={`/api/v1/imports/${record.id}/original`}
                  download
                  aria-label={`Download original ${record.fileName}`}
                  className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-control)] border border-rule px-3 text-control hover:bg-surface"
                >
                  <Download size={16} aria-hidden />
                  Download original
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ArchivedRow({
  kind,
  name,
  when,
  note,
  verb = "Archived",
  onRestore,
  onPurge,
}: {
  kind: string;
  name: string;
  when: string;
  note?: string | undefined;
  verb?: string;
  onRestore?: () => Promise<void>;
  onPurge?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0">
        <p className="truncate">
          <span className="text-ink-muted">{kind}:</span> {name}
        </p>
        <p className="text-control text-ink-muted">
          {verb} {day(when)}
        </p>
        {note ? <p className="text-control text-ink-muted">{note}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {onRestore ? (
          <Button
            icon={<ArchiveRestore size={16} aria-hidden />}
            busy={busy}
            aria-label={`Restore ${name}`}
            onClick={() => {
              setBusy(true);
              void onRestore().finally(() => {
                setBusy(false);
              });
            }}
          >
            Restore
          </Button>
        ) : null}
        {onPurge ? (
          <Button
            variant="ghost"
            className="text-danger"
            icon={<Trash2 size={16} aria-hidden />}
            aria-label={`Delete ${name} permanently`}
            onClick={onPurge}
          >
            Delete permanently…
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function Retention({ data, onChanged }: { data: HistoryDto; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const current = data.retention.days;
  const [choice, setChoice] = useState<string>(current === null ? "keep" : String(current));
  const [preview, setPreview] = useState<RetentionPreviewDto | null>(null);
  const days = choice === "keep" ? null : (Number(choice) as RetentionDays);

  useEffect(() => {
    if (days === null) return;
    let live = true;
    apiFetch<RetentionPreviewDto>(`/retention/preview?days=${String(days)}`)
      .then((result) => {
        if (live) setPreview(result);
      })
      .catch(() => {
        if (live) setPreview(null);
      });
    return () => {
      live = false;
    };
  }, [days]);

  const save = async () => {
    try {
      await apiFetch("/retention", {
        method: "PUT",
        body: {
          expectedVersion: data.retention.workspaceVersion,
          days,
          ...(days === null ? {} : { confirm: true }),
        },
      });
      if (days !== null) {
        await apiFetch("/retention/prune", { method: "POST", body: { days, confirm: true } });
      }
      toast.show({
        title: "Saved",
        description:
          days === null
            ? "Every revision is kept."
            : `Automatic revisions older than ${String(days)} days are removed.`,
      });
    } catch (error) {
      toast.show({ title: "Couldn't save", description: errorMessage(error), tone: "danger" });
    }
    await onChanged();
  };

  const changed = days !== current;
  const removable = days !== null && preview?.days === days ? preview.removable.total : null;

  return (
    <section aria-labelledby="history-retention" className="flex flex-col gap-2">
      <h2 id="history-retention" className="font-semibold">
        Keeping automatic revisions
      </h2>
      <p className="text-control text-ink-muted">
        This applies to every novel in your workspace. By default every revision is kept. If you
        choose a period, automatic revisions older than it are removed each day, except the newest{" "}
        {RETENTION_KEEP_NEWEST} of each scene, Codex entry and musing. Removed revisions cannot be
        brought back.
      </p>
      <SelectField
        label="When to remove automatic revisions"
        value={choice}
        disabled={!data.retention.canChange}
        onChange={(event) => {
          setChoice(event.target.value);
        }}
        options={[
          { value: "keep", label: "Keep all (default)" },
          ...RETENTION_CHOICES.map((value) => ({
            value: String(value),
            label: `Remove after ${String(value)} days`,
          })),
        ]}
      />
      {!data.retention.canChange ? (
        <p className="text-control text-ink-muted">Only the workspace owner can change this.</p>
      ) : null}
      {days !== null ? (
        <p aria-live="polite" className="text-control" data-testid="retention-preview">
          {removable === null
            ? "Counting…"
            : removable === 0
              ? "Nothing would be removed now."
              : `${plural(removable, "automatic revision", "automatic revisions")} would be removed now.`}
        </p>
      ) : null}
      {data.retention.canChange && changed ? (
        <div>
          {days === null ? (
            <Button variant="primary" onClick={() => void save()}>
              Keep all revisions
            </Button>
          ) : (
            <ConfirmDialog
              title="Remove older automatic revisions?"
              description={`${removable === null ? "Older" : plural(removable, "automatic revision", "automatic revisions")} will be removed now across all your novels, and older ones each day after. Checkpoints, named revisions and safety copies are kept. This cannot be undone.`}
              confirmLabel="Remove and save"
              danger
              onConfirm={save}
              trigger={(open) => (
                <Button variant="primary" disabled={removable === null} onClick={open}>
                  Save rule…
                </Button>
              )}
            />
          )}
        </div>
      ) : null}
    </section>
  );
}
