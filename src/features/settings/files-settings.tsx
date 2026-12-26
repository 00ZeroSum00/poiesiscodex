"use client";

import { DatabaseBackup, FolderInput, FolderOpen, FolderSearch } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  desktopBridge,
  type BackupItem,
  type BackupState,
  type FolderKind,
} from "@/features/edition/edition.tsx";
import { formatBytes } from "@/shared/text/bytes.ts";
import { ago } from "@/shared/system/status-text.ts";

// Settings → Your files, in the Windows edition only: where books and backups are, backing up,
// restoring and moving (P20-03, P20-05). The program does the work; the page names a backup or
// a kind of folder, never a path.

type Folders = Record<FolderKind, string | null>;
type Move = { kind: FolderKind; folder: string; notes: string[] };

const FIRST_SHOWN = 5;
const PURPOSE: Record<BackupItem["purpose"], string | null> = {
  routine: null,
  "pre-upgrade": "Before an update",
  "pre-recover": "Before restoring",
};
const FROM: Record<BackupItem["from"], string | null> = {
  these: null,
  windows: "From other PoiesisCodex books",
  docker: "From the Docker edition",
};
const when = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const Loading = <p className="text-ink-muted">Loading…</p>;

export function FilesSettings() {
  const toast = useToast();
  const [folders, setFolders] = useState<Folders | null>(null);
  const [state, setState] = useState<BackupState | null>(null);
  const [failed, setFailed] = useState(false);
  const [working, setWorking] = useState<"backup" | "find" | "choose" | "move" | null>(null);
  const [move, setMove] = useState<Move | null>(null);
  const [restoring, setRestoring] = useState<BackupItem | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);

  const load = useCallback(() => {
    const bridge = desktopBridge();
    (bridge
      ? Promise.all([bridge.folders(), bridge.backups()])
      : Promise.reject(new Error("no bridge"))
    ).then(
      ([nextFolders, nextState]) => {
        setFolders(nextFolders);
        setState(nextState);
      },
      () => {
        setFailed(true);
      },
    );
  }, []);
  useEffect(load, [load]);
  // One that the program began by itself.
  const elsewhereBusy = state?.backingUp === true && working !== "backup";
  useEffect(() => {
    if (!elsewhereBusy) return;
    const timer = setInterval(load, 1500);
    return () => {
      clearInterval(timer);
    };
  }, [elsewhereBusy, load]);

  async function during<T>(what: typeof working, work: () => Promise<T>): Promise<T | undefined> {
    setWorking(what);
    try {
      return await work();
    } catch {
      toast.show({
        title: "That didn't work",
        description: "Nothing was changed. Close PoiesisCodex and try again.",
        tone: "danger",
      });
      return undefined;
    } finally {
      setWorking(null);
    }
  }

  const bridge = () => {
    const found = desktopBridge();
    if (!found) throw new Error("no bridge");
    return found;
  };
  const open = async (kind: FolderKind) => {
    const opened = await bridge()
      .openFolder(kind)
      .catch(() => false);
    if (!opened)
      toast.show({
        title: "The folder couldn't be opened",
        description: "If it is on another drive, connect it first.",
        tone: "danger",
      });
  };
  const chooseMove = async (kind: FolderKind) => {
    const place = await during("choose", () => bridge().chooseMove(kind));
    if (!place) return;
    if (place.folder === null)
      toast.show({
        title: "This place can't be used",
        description: place.problem ?? "",
        tone: "danger",
      });
    else setMove({ kind, folder: place.folder, notes: place.notes });
  };
  const doMove = async ({ kind }: Move) => {
    const result = await during("move", () => bridge().move(kind));
    // For books the program shows its own screen now.
    if (!result || kind === "books") return;
    setMove(null);
    load();
    if (result.problem)
      toast.show({ title: "Not moved", description: result.problem, tone: "danger" });
    else toast.show({ title: "The backup folder was changed", tone: "ok" });
  };
  const settleOldCopy = async (at: number, what: "delete" | "keep") => {
    const result = await during("move", () => bridge().oldCopy(at, what));
    setDeleting(null);
    if (!result) return;
    setState(result);
    if (result.failed !== null)
      toast.show({
        title: "The old copy couldn't be deleted completely",
        description: result.failed,
        tone: "danger",
      });
    else if (what === "delete") toast.show({ title: "The old copy was deleted", tone: "ok" });
  };

  if (failed)
    return (
      <p role="alert" className="text-danger">
        Your files couldn&apos;t be shown. Close PoiesisCodex and open it again.
      </p>
    );
  const own = state?.backups.filter((each) => each.from === "these") ?? [];
  const newest = own[0];
  const oldCopy = deleting === null ? undefined : state?.oldCopies[deleting];
  const backingUp = working === "backup" || state?.backingUp === true;

  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <section aria-labelledby="books-heading" className="flex flex-col items-start gap-3">
        <h2 id="books-heading" className="text-base font-semibold">
          Books
        </h2>
        <p className="max-w-prose text-ink-muted">
          Your library: text, pictures and research. Please don&apos;t change anything inside this
          folder; use Export to take a copy of a book.
        </p>
        <Folder folders={folders} kind="books" />
        <div className="flex flex-wrap gap-2">
          <Button icon={<FolderOpen size={16} aria-hidden />} onClick={() => void open("books")}>
            Open books folder
          </Button>
          <Button
            icon={<FolderInput size={16} aria-hidden />}
            disabled={working !== null}
            onClick={() => void chooseMove("books")}
          >
            Move books…
          </Button>
        </div>
        <OldCopies kind="books" state={state} onKeep={settleOldCopy} onDelete={setDeleting} />
      </section>

      <section aria-labelledby="backups-heading" className="flex flex-col items-start gap-3">
        <h2 id="backups-heading" className="text-base font-semibold">
          Backups
        </h2>
        <p className="max-w-prose text-ink-muted">
          While PoiesisCodex is open it makes a backup every few hours. It keeps all of the last two
          days, then one for each of 7 days, 4 weeks and 6 months.
        </p>
        <Folder folders={folders} kind="backups" />
        <p role="status">
          {state === null
            ? "Loading…"
            : backingUp
              ? "Making a backup…"
              : newest
                ? `Last backup: ${ago(newest.createdAt, new Date())}, ${formatBytes(newest.bytes)}.`
                : folders?.backups
                  ? "There is no backup yet."
                  : "Nothing is backed up. Choose a folder first."}
        </p>
        {state?.problem && !backingUp ? (
          <p role="alert" className="text-danger">
            {state.problem}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {folders?.backups ? (
            <>
              <Button
                variant="primary"
                icon={<DatabaseBackup size={16} aria-hidden />}
                busy={backingUp}
                disabled={working !== null}
                onClick={() =>
                  void during("backup", () => bridge().backUp()).then((next) => {
                    if (next) setState(next);
                  })
                }
              >
                Back up now
              </Button>
              <Button
                icon={<FolderOpen size={16} aria-hidden />}
                onClick={() => void open("backups")}
              >
                Open backups folder
              </Button>
            </>
          ) : null}
          <Button
            icon={<FolderInput size={16} aria-hidden />}
            disabled={folders === null || working !== null}
            onClick={() => void chooseMove("backups")}
          >
            {folders && !folders.backups ? "Choose a folder…" : "Move backups…"}
          </Button>
        </div>
        <OldCopies kind="backups" state={state} onKeep={settleOldCopy} onDelete={setDeleting} />
      </section>

      <section aria-labelledby="restore-heading" className="flex flex-col items-start gap-3">
        <h2 id="restore-heading" className="text-base font-semibold">
          Restore a backup
        </h2>
        <p className="max-w-prose text-ink-muted">
          This puts all books back as they were in a backup. You can also bring in books from
          another computer or from the Docker edition: choose the folder with their backup.
        </p>
        {folders && !folders.backups ? (
          <p>Choose a folder for backups first: your present books are saved there before.</p>
        ) : state === null ? (
          Loading
        ) : (
          <>
            {state.backups.length > 0 ? (
              <BackupList
                label="Backups"
                items={state.backups}
                disabled={working !== null}
                onRestore={setRestoring}
              />
            ) : (
              <p>There is nothing to restore yet.</p>
            )}
            {state.elsewhere ? (
              <div className="flex w-full flex-col gap-2">
                <h3 className="font-semibold wrap-anywhere">In {state.elsewhere.folder}</h3>
                {state.elsewhere.backups.length > 0 ? (
                  <BackupList
                    label="Backups in the other folder"
                    items={state.elsewhere.backups}
                    disabled={working !== null}
                    onRestore={setRestoring}
                  />
                ) : (
                  <p role="status">There are no PoiesisCodex backups in this folder.</p>
                )}
              </div>
            ) : null}
            <Button
              icon={<FolderSearch size={16} aria-hidden />}
              disabled={working !== null}
              onClick={() =>
                void during("find", () => bridge().findBackups()).then((next) => {
                  if (next) setState(next);
                })
              }
            >
              Look in another folder…
            </Button>
          </>
        )}
      </section>

      <Dialog
        open={move !== null}
        onOpenChange={(next) => {
          if (!next && working === null) setMove(null);
        }}
        title={
          move?.kind === "books"
            ? "Move your books?"
            : folders?.backups
              ? "Move your backups?"
              : "Keep backups here?"
        }
      >
        {move ? (
          <div className="flex flex-col items-start gap-4">
            <p>PoiesisCodex makes this folder:</p>
            <Path text={move.folder} />
            {move.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
            {folders?.[move.kind] ? (
              <p className="text-ink-muted">
                {move.kind === "books"
                  ? "PoiesisCodex closes your books, copies them, checks every file and opens them again. "
                  : "The backups are copied and every file is checked. "}
                The old copy stays until you delete it.
              </p>
            ) : null}
            <Button variant="primary" busy={working === "move"} onClick={() => void doMove(move)}>
              {folders?.[move.kind] ? `Move ${move.kind}` : "Use this folder"}
            </Button>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={restoring !== null}
        onOpenChange={(next) => {
          if (!next) setRestoring(null);
        }}
        title="Restore this backup?"
      >
        {restoring ? (
          <div className="flex flex-col items-start gap-4">
            <p>
              All your books go back to how they were on{" "}
              <strong>{when(restoring.createdAt)}</strong>. What you wrote after that is no longer
              in the app.
            </p>
            <p>
              Before that, PoiesisCodex makes a backup of your books as they are now, so you can go
              back. It is never deleted automatically.
            </p>
            {restoring.from === "these" ? null : (
              <p>
                These are other books, not the ones you have now. Keys of cloud AI services have to
                be entered again.
              </p>
            )}
            <Button
              variant="danger"
              onClick={() => {
                const { id } = restoring;
                setRestoring(null);
                void during("move", () => bridge().restore(id));
              }}
            >
              Restore this backup
            </Button>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={oldCopy !== undefined}
        onOpenChange={(next) => {
          if (!next && working === null) setDeleting(null);
        }}
        title={oldCopy?.kind === "books" ? "Delete the old books folder?" : "Delete old backups?"}
      >
        {oldCopy && deleting !== null ? (
          <div className="flex flex-col items-start gap-4">
            <Path text={oldCopy.folder} />
            <p>
              This can&apos;t be undone. The {oldCopy.kind} you use now are in another folder and
              stay as they are. Files that PoiesisCodex didn&apos;t make are left alone.
            </p>
            <Button
              variant="danger"
              busy={working === "move"}
              onClick={() => void settleOldCopy(deleting, "delete")}
            >
              Delete old copy
            </Button>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}

function Path({ text }: { text: string }) {
  return (
    <p className="w-full rounded-[var(--radius-control)] border border-rule bg-sunken px-3 py-2 wrap-anywhere select-text">
      {text}
    </p>
  );
}

function Folder({ folders, kind }: { folders: Folders | null; kind: FolderKind }) {
  return <Path text={folders === null ? "…" : (folders[kind] ?? "No folder chosen")} />;
}

function OldCopies({
  kind,
  state,
  onKeep,
  onDelete,
}: {
  kind: FolderKind;
  state: BackupState | null;
  onKeep: (at: number, what: "keep") => Promise<void>;
  onDelete: (at: number) => void;
}) {
  return state?.oldCopies.map((copy, at) =>
    copy.kind === kind ? (
      <div
        key={copy.folder}
        className="flex w-full flex-col items-start gap-2 rounded-[var(--radius-panel)] border border-rule p-3"
      >
        <p className="wrap-anywhere">
          The old copy is still in <span className="select-text">{copy.folder}</span>. It isn&apos;t
          used any more.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => {
              onDelete(at);
            }}
          >
            Delete old copy…
          </Button>
          <Button variant="ghost" onClick={() => void onKeep(at, "keep")}>
            Keep it
          </Button>
        </div>
      </div>
    ) : null,
  );
}

function BackupList({
  label,
  items,
  disabled,
  onRestore,
}: {
  label: string;
  items: BackupItem[];
  disabled: boolean;
  onRestore: (item: BackupItem) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, FIRST_SHOWN);
  return (
    <div className="flex w-full flex-col items-start gap-2">
      <ul
        aria-label={label}
        className="w-full divide-y divide-rule rounded-[var(--radius-panel)] border border-rule"
      >
        {shown.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2">
            <div className="min-w-0 flex-1 basis-56">
              <p className="font-medium">{when(item.createdAt)}</p>
              <p className="text-xs text-ink-muted">
                {[
                  PURPOSE[item.purpose],
                  FROM[item.from],
                  formatBytes(item.bytes),
                  `version ${item.appVersion}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              {item.problem ? <p className="text-xs">{item.problem}</p> : null}
            </div>
            <Button
              aria-label={`Restore the backup of ${when(item.createdAt)}`}
              disabled={disabled || item.problem !== null}
              onClick={() => {
                onRestore(item);
              }}
            >
              Restore…
            </Button>
          </li>
        ))}
      </ul>
      {items.length > shown.length ? (
        <Button
          variant="ghost"
          onClick={() => {
            setAll(true);
          }}
        >
          Show all {items.length} backups
        </Button>
      ) : null}
    </div>
  );
}
