"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type SubmitEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage, newIdempotencyKey } from "@/features/api/client.ts";
import type { TemplateDto } from "@/shared/schemas/structure.ts";
import { describeTemplate } from "@/shared/ui/template-text.ts";
import {
  NOVEL_STATUSES,
  NOVEL_STATUS_LABEL,
  type NovelDto,
  type NovelStatus,
  type Page,
  type SeriesDto,
} from "@/shared/schemas/library.ts";

function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-[var(--radius-control)] border border-danger px-3 py-2 text-danger"
    >
      {message}
    </p>
  );
}

/** Active series the user can add a book to. */
export function useSeriesChoices(enabled: boolean): { id: string; title: string }[] {
  const [choices, setChoices] = useState<{ id: string; title: string }[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    apiFetch<Page<SeriesDto>>("/series?sort=title&limit=200", { signal: controller.signal })
      .then((page) => {
        setChoices(page.items.map((series) => ({ id: series.id, title: series.title })));
      })
      .catch(() => {
        // A failed lookup only hides the series choice; the novel can still be created.
      });
    return () => {
      controller.abort();
    };
  }, [enabled]);
  return choices;
}

export function CreateNovelDialog({
  open,
  onOpenChange,
  authorName,
  defaultSeriesId,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  authorName: string;
  defaultSeriesId?: string;
  onCreated: (novel: NovelDto) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New novel"
      description="You can change all of this later in the novel's settings."
    >
      {/* Mounted only while open, so every opening starts with a clean form and key. */}
      <CreateNovelForm
        authorName={authorName}
        {...(defaultSeriesId ? { defaultSeriesId } : {})}
        onClose={() => {
          onOpenChange(false);
        }}
        onCreated={onCreated}
      />
    </Dialog>
  );
}

function CreateNovelForm({
  authorName,
  defaultSeriesId,
  onClose,
  onCreated,
}: {
  authorName: string;
  defaultSeriesId?: string;
  onClose: () => void;
  onCreated: (novel: NovelDto) => void;
}) {
  const toast = useToast();
  const router = useRouter();
  const series = useSeriesChoices(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per dialog opening: a double submit or a retry after a lost response
  // cannot create the novel twice (MP§7).
  const [key] = useState(newIdempotencyKey);
  const [templates, setTemplates] = useState<TemplateDto[]>([]);
  const [templateId, setTemplateId] = useState("");

  useEffect(() => {
    let live = true;
    apiFetch<TemplateDto[]>("/templates")
      .then((list) => {
        if (live) setTemplates(list);
      })
      // Templates are optional: without them the novel starts empty.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const chosenTemplate = templates.find((t) => t.id === templateId) ?? null;

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    const seriesId = text("seriesId");
    setBusy(true);
    setError(null);
    try {
      const novel = await apiFetch<NovelDto>("/novels", {
        method: "POST",
        headers: { "idempotency-key": key },
        body: {
          title: text("title"),
          subtitle: text("subtitle"),
          authorName: text("authorName"),
          status: text("status") as NovelStatus,
          ...(seriesId ? { seriesId } : {}),
          ...(templateId ? { templateId } : {}),
        },
      });
      onClose();
      onCreated(novel);
      toast.show({ title: "Novel created", description: novel.title, tone: "ok" });
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught, "Couldn't create the novel."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <TextField label="Title" name="title" required maxLength={200} autoFocus autoComplete="off" />
      <TextField label="Subtitle" name="subtitle" maxLength={200} autoComplete="off" />
      <TextField label="Author name" name="authorName" maxLength={200} defaultValue={authorName} />
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Status"
          name="status"
          defaultValue="planning"
          options={NOVEL_STATUSES.map((value) => ({ value, label: NOVEL_STATUS_LABEL[value] }))}
        />
        <SelectField
          label="Series"
          name="seriesId"
          defaultValue={defaultSeriesId ?? ""}
          options={[
            { value: "", label: "Standalone (no series)" },
            ...series.map((item) => ({ value: item.id, label: item.title })),
          ]}
        />
      </div>
      <SelectField
        label="Start from"
        value={templateId}
        onChange={(event) => {
          setTemplateId(event.target.value);
        }}
        options={[
          { value: "", label: "An empty novel" },
          ...templates.map((t) => ({
            value: t.id,
            label: `${t.name}${t.builtIn ? " (built in)" : ""}`,
          })),
        ]}
        hint={
          chosenTemplate
            ? `Adds ${describeTemplate(chosenTemplate)}. No manuscript text or Codex entries.`
            : "Save your own templates from a novel's Plan → Templates."
        }
      />
      <FormError message={error} />
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          Create novel
        </Button>
      </div>
    </form>
  );
}

export function CreateSeriesDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (series: SeriesDto) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New series"
      description="Group related novels and keep them in reading order."
    >
      <CreateSeriesForm
        onClose={() => {
          onOpenChange(false);
        }}
        onCreated={onCreated}
      />
    </Dialog>
  );
}

function CreateSeriesForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (series: SeriesDto) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [key] = useState(newIdempotencyKey);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => {
      const value = form.get(name);
      return typeof value === "string" ? value : "";
    };
    setBusy(true);
    setError(null);
    try {
      const series = await apiFetch<SeriesDto>("/series", {
        method: "POST",
        headers: { "idempotency-key": key },
        body: { title: text("title"), description: text("description") },
      });
      onClose();
      onCreated(series);
      toast.show({ title: "Series created", description: series.title, tone: "ok" });
    } catch (caught) {
      setError(errorMessage(caught, "Couldn't create the series."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
      <TextField
        label="Series title"
        name="title"
        required
        maxLength={200}
        autoFocus
        autoComplete="off"
      />
      <TextAreaField label="Description" name="description" maxLength={5000} />
      <FormError message={error} />
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" busy={busy}>
          Create series
        </Button>
      </div>
    </form>
  );
}

/**
 * Permanent deletion (LIB-007, UI-012): only from the trash, only by typing the exact title.
 * The button stays disabled until the title matches.
 */
export function PurgeDialog({
  target,
  kind,
  onOpenChange,
  onPurged,
}: {
  target: { id: string; title: string; version: number } | null;
  kind: "novel" | "series";
  onOpenChange: (open: boolean) => void;
  onPurged: () => void;
}) {
  if (!target) return null;
  return (
    <PurgeForm
      key={target.id}
      target={target}
      kind={kind}
      onOpenChange={onOpenChange}
      onPurged={onPurged}
    />
  );
}

function PurgeForm({
  target,
  kind,
  onOpenChange,
  onPurged,
}: {
  target: { id: string; title: string; version: number };
  kind: "novel" | "series";
  onOpenChange: (open: boolean) => void;
  onPurged: () => void;
}) {
  const toast = useToast();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const matches = typed === target.title;

  async function purge() {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/${kind === "novel" ? "novels" : "series"}/${target.id}`, {
        method: "DELETE",
        body: { expectedVersion: target.version, confirmTitle: typed },
      });
      onOpenChange(false);
      toast.show({ title: "Deleted permanently", description: target.title, tone: "ok" });
      onPurged();
    } catch (caught) {
      setError(errorMessage(caught, "Couldn't delete it."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title={`Delete “${target.title}” permanently?`}
      description={
        kind === "novel"
          ? "The novel and its cover are removed from this server. This cannot be undone. Backups made before now still contain it."
          : "The series is removed from this server. This cannot be undone."
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (matches) void purge();
        }}
        className="flex flex-col gap-3"
      >
        <TextField
          label={`Type the title to confirm: ${target.title}`}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
          }}
          autoComplete="off"
          spellCheck={false}
        />
        <FormError message={error} />
        <div className="flex justify-end gap-2 pt-1">
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button type="submit" variant="danger" disabled={!matches} busy={busy}>
            Delete permanently
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Shown when a book's series is archived or in the trash: restoring it alone needs an
 * explicit choice to take it out of the series (LIB-007).
 */
export function DetachDialog({
  target,
  onOpenChange,
  onConfirm,
}: {
  target: { title: string; seriesTitle: string } | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (!target) return null;
  return (
    <Dialog
      open
      onOpenChange={onOpenChange}
      title="Restore without its series?"
      description={`“${target.title}” belongs to “${target.seriesTitle}”, which is archived or in the trash. Restore the series to bring its books back together, or restore this book on its own as a standalone novel.`}
    >
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          onClick={() => {
            onOpenChange(false);
          }}
        >
          Cancel
        </Button>
        <Button
          variant="primary"
          busy={busy}
          onClick={() => {
            setBusy(true);
            void onConfirm().finally(() => {
              setBusy(false);
            });
          }}
        >
          Restore as standalone
        </Button>
      </div>
    </Dialog>
  );
}
