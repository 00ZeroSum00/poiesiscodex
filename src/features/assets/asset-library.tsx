"use client";

import { Map as MapIcon, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { SelectField, TextAreaField, TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { PurgeDialog } from "@/features/project/purge-dialog.tsx";
import {
  LIBRARY_IMAGE_ACCEPT,
  LIBRARY_IMAGE_MAX_BYTES,
  libraryImageUrl,
  type AssetScope,
  type LibraryAssetDto,
  type StorageUsageDto,
} from "@/shared/schemas/assets.ts";
import type { NovelDto, Page, SeriesDto } from "@/shared/schemas/library.ts";
import type { PurgeTarget } from "@/shared/schemas/purge.ts";
import { formatBytes } from "@/shared/text/bytes.ts";

// Library → Images (ADR-122, EXN-001): images and maps with title, caption, alt text, folder
// and tags, for the whole library, a series or a novel. Uploads are checked on the server;
// a duplicate is offered instead of being stored twice. Archive and trash first; permanent
// deletion is the owner's, from the trash, after a preview of what it is shown with.

type View = "active" | "archived" | "trash";

export function StorageMeter({ usage }: { usage: StorageUsageDto | null }) {
  // Keeps its place while loading, so the button beside it doesn't move under a finger.
  if (!usage) {
    return (
      <div aria-hidden className="flex min-w-48 flex-col gap-1 text-xs">
        <div className="h-2" />
        <span>&nbsp;</span>
      </div>
    );
  }
  const share = usage.quotaBytes > 0 ? usage.usedBytes / usage.quotaBytes : 0;
  const percent = Math.min(100, Math.round(share * 100));
  const text = `${formatBytes(usage.usedBytes)} of ${formatBytes(usage.quotaBytes)} used`;
  return (
    <div className="flex min-w-48 flex-col gap-1 text-xs text-ink-muted">
      <div
        role="meter"
        aria-label="Storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={text}
        className="h-2 overflow-hidden rounded-full bg-sunken"
      >
        <div
          className={`h-full ${share >= 0.9 ? "bg-danger" : "bg-accent"}`}
          style={{ width: `${String(percent)}%` }}
        />
      </div>
      <span>{text}</span>
    </div>
  );
}

export function useStorageUsage() {
  const [usage, setUsage] = useState<StorageUsageDto | null>(null);
  const reload = useCallback(async () => {
    try {
      setUsage(await apiFetch<StorageUsageDto>("/library-assets/storage"));
    } catch {
      setUsage(null);
    }
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch
    void reload();
  }, [reload]);
  return { usage, reload };
}

export function AssetLibrary({ canWrite, canPurge }: { canWrite: boolean; canPurge: boolean }) {
  const [items, setItems] = useState<LibraryAssetDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("active");
  const [q, setQ] = useState("");
  const [folder, setFolder] = useState<string | null>(null);
  const [tag, setTag] = useState("");
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [purging, setPurging] = useState<PurgeTarget | null>(null);
  const storage = useStorageUsage();

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ view });
      setItems(await apiFetch<LibraryAssetDto[]>(`/library-assets?${query.toString()}`));
      setError(null);
    } catch (caught) {
      setError(errorMessage(caught, "Images could not be loaded."));
    }
  }, [view]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on view change
    void load();
  }, [load]);

  const folders = useMemo(
    () => [...new Set((items ?? []).map((i) => i.folder))].sort((a, b) => a.localeCompare(b)),
    [items],
  );
  const tags = useMemo(
    () => [...new Set((items ?? []).flatMap((i) => i.tags))].sort((a, b) => a.localeCompare(b)),
    [items],
  );
  const shown = (items ?? []).filter((item) => {
    if (folder !== null && item.folder !== folder) return false;
    if (tag && !item.tags.includes(tag)) return false;
    const needle = q.trim().toLowerCase();
    return (
      !needle ||
      [item.title, item.caption, item.altText, ...item.tags].some((t) =>
        t.toLowerCase().includes(needle),
      )
    );
  });
  const open = items?.find((i) => i.id === openId) ?? null;

  const changed = (next: LibraryAssetDto | null) => {
    void load();
    void storage.reload();
    if (!next) setOpenId(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-2xl text-ink-muted">
          Images and maps for your books: reference pictures, character art, floor plans and maps.
          Show them with Codex entries and scenes. Files stay on this server.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <StorageMeter usage={storage.usage} />
          {canWrite && (
            <Button
              onClick={() => {
                setAdding(true);
              }}
            >
              <Plus aria-hidden className="size-4" /> Add image
            </Button>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="font-medium">Find images</span>
          <span className="flex items-center gap-2 rounded-[var(--radius-control)] border border-rule bg-paper px-2">
            <Search aria-hidden className="size-4 text-ink-muted" />
            <input
              type="search"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
              }}
              placeholder="Title, caption or tag"
              className="h-9 min-w-0 flex-1 bg-transparent outline-none"
            />
          </span>
        </label>
        <SelectField
          label="Folder"
          value={folder === null ? "*" : folder}
          onChange={(e) => {
            setFolder(e.target.value === "*" ? null : e.target.value);
          }}
          options={[
            { value: "*", label: "All folders" },
            ...folders.map((f) => ({ value: f, label: f || "No folder" })),
          ]}
        />
        <SelectField
          label="Tag"
          value={tag}
          onChange={(e) => {
            setTag(e.target.value);
          }}
          options={[{ value: "", label: "Any tag" }, ...tags.map((t) => ({ value: t, label: t }))]}
        />
        <SelectField
          label="Show"
          value={view}
          onChange={(e) => {
            setView(e.target.value as View);
          }}
          options={[
            { value: "active", label: "Images" },
            { value: "archived", label: "Archived" },
            { value: "trash", label: "Trash" },
          ]}
        />
      </div>
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      {items && shown.length === 0 && (
        <p className="text-ink-muted">
          {items.length === 0
            ? view === "active"
              ? "No images yet."
              : view === "archived"
                ? "Nothing archived."
                : "The trash is empty."
            : "No images match."}
        </p>
      )}
      {shown.length > 0 && (
        <ul aria-label="Images" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {shown.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => {
                  setOpenId(item.id);
                }}
                className="flex w-full flex-col gap-1 rounded-[var(--radius-panel)] border border-rule p-2 text-left hover:border-accent"
              >
                <span className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded bg-sunken">
                  {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image */}
                  <img
                    src={libraryImageUrl(item.assetId, "thumb")}
                    alt=""
                    loading="lazy"
                    className="max-h-full max-w-full object-contain"
                  />
                </span>
                <span className="flex items-center gap-1 font-medium break-words">
                  {item.isMap && <MapIcon aria-label="Map" className="size-4 shrink-0" />}
                  {item.title}
                </span>
                <span className="text-xs text-ink-muted">
                  {[item.folder, item.scope.level === "account" ? null : item.scope.title]
                    .filter(Boolean)
                    .join(" · ") || " "}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <UploadDialog
          folders={folders}
          onClose={() => {
            setAdding(false);
          }}
          onOpenExisting={(id) => {
            setAdding(false);
            setView("active");
            setOpenId(id);
          }}
          onUploaded={(created) => {
            setAdding(false);
            changed(created);
          }}
        />
      )}
      {open && (
        <AssetDialog
          key={open.id}
          item={open}
          folders={folders}
          canWrite={canWrite}
          canPurge={canPurge}
          onClose={() => {
            setOpenId(null);
          }}
          onChanged={changed}
          onPurge={() => {
            setOpenId(null);
            setPurging({ kind: "library_asset", id: open.id });
          }}
        />
      )}
      <PurgeDialog
        target={purging}
        onClose={() => {
          setPurging(null);
        }}
        onDeleted={() => {
          setPurging(null);
          changed(null);
        }}
      />
    </div>
  );
}

const tagList = (text: string) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

function MetadataFields({
  value,
  folders,
  onChange,
}: {
  value: Metadata;
  folders: string[];
  onChange: (next: Metadata) => void;
}) {
  const set = (patch: Partial<Metadata>) => {
    onChange({ ...value, ...patch });
  };
  return (
    <>
      <TextField
        label="Title"
        maxLength={200}
        value={value.title}
        onChange={(e) => {
          set({ title: e.target.value });
        }}
      />
      <TextAreaField
        label="Caption"
        rows={2}
        maxLength={2000}
        value={value.caption}
        onChange={(e) => {
          set({ caption: e.target.value });
        }}
      />
      <TextField
        label="Alt text"
        maxLength={500}
        value={value.altText}
        hint="What the image shows, for people using a screen reader."
        onChange={(e) => {
          set({ altText: e.target.value });
        }}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Folder"
          maxLength={80}
          list="asset-folders"
          value={value.folder}
          onChange={(e) => {
            set({ folder: e.target.value });
          }}
        />
        <datalist id="asset-folders">
          {folders.filter(Boolean).map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
        <TextField
          label="Tags"
          hint="Separated by commas."
          value={value.tags}
          onChange={(e) => {
            set({ tags: e.target.value });
          }}
        />
      </div>
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={value.isMap}
          onChange={(e) => {
            set({ isMap: e.target.checked });
          }}
        />
        This is a map
      </label>
    </>
  );
}

interface Metadata {
  title: string;
  caption: string;
  altText: string;
  folder: string;
  tags: string;
  isMap: boolean;
}

function UploadDialog({
  folders,
  onClose,
  onUploaded,
  onOpenExisting,
}: {
  folders: string[];
  onClose: () => void;
  onUploaded: (created: LibraryAssetDto) => void;
  onOpenExisting: (id: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [meta, setMeta] = useState<Metadata>({
    title: "",
    caption: "",
    altText: "",
    folder: "",
    tags: "",
    isMap: false,
  });
  const [scope, setScope] = useState("account");
  const [scopes, setScopes] = useState<{ value: string; label: string }[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void Promise.all([
      apiFetch<Page<NovelDto>>("/novels?limit=200"),
      apiFetch<Page<SeriesDto>>("/series?limit=200"),
    ])
      .then(([novels, series]) => {
        setScopes([
          ...series.items.map((s) => ({ value: `series:${s.id}`, label: `Series: ${s.title}` })),
          ...novels.items.map((n) => ({ value: `novel:${n.id}`, label: `Novel: ${n.title}` })),
        ]);
      })
      .catch(() => undefined);
  }, []);

  const save = async () => {
    setProblem(null);
    setExisting(null);
    if (!file) {
      setProblem("Choose an image file.");
      return;
    }
    if (file.size > LIBRARY_IMAGE_MAX_BYTES) {
      setProblem("Images can be up to 25 MB.");
      return;
    }
    const title = meta.title.trim() || file.name.replace(/\.[^.]+$/, "").slice(0, 200);
    const [level, id] = scope.split(":");
    const assetScope: AssetScope =
      level === "novel" && id
        ? { level: "novel", novelId: id }
        : level === "series" && id
          ? { level: "series", seriesId: id }
          : { level: "account" };
    const form = new FormData();
    form.set("file", file, file.name);
    form.set("title", title || "Untitled image");
    form.set("caption", meta.caption);
    form.set("altText", meta.altText);
    form.set("folder", meta.folder);
    form.set("tags", JSON.stringify(tagList(meta.tags)));
    form.set("isMap", String(meta.isMap));
    form.set("scope", JSON.stringify(assetScope));
    setBusy(true);
    try {
      onUploaded(
        await apiFetch<LibraryAssetDto>("/library-assets", { method: "POST", body: form }),
      );
    } catch (caught) {
      setProblem(errorMessage(caught, "The image couldn't be added."));
      const details =
        caught instanceof ApiClientError
          ? (caught.details as { reason?: string; libraryAssetId?: string; trashed?: boolean })
          : null;
      if (details?.reason === "duplicate" && details.libraryAssetId && !details.trashed)
        setExisting(details.libraryAssetId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="Add an image"
      description="PNG, JPEG, WebP or GIF, up to 25 MB. Location and camera details are removed."
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Image file</span>
          <input
            type="file"
            accept={LIBRARY_IMAGE_ACCEPT.join(",")}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
            }}
          />
        </label>
        <MetadataFields value={meta} folders={folders} onChange={setMeta} />
        <SelectField
          label="Belongs to"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value);
          }}
          hint="Novels see their own images, their series' and the whole library's."
          options={[{ value: "account", label: "The whole library" }, ...scopes]}
        />
        {problem && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-danger">
            <span>{problem}</span>
            {existing && (
              <Button
                variant="ghost"
                onClick={() => {
                  onOpenExisting(existing);
                }}
              >
                Open it
              </Button>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? "Adding…" : "Add image"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function AssetDialog({
  item,
  folders,
  canWrite,
  canPurge,
  onClose,
  onChanged,
  onPurge,
}: {
  item: LibraryAssetDto;
  folders: string[];
  canWrite: boolean;
  canPurge: boolean;
  onClose: () => void;
  onChanged: (next: LibraryAssetDto | null) => void;
  onPurge: () => void;
}) {
  const toast = useToast();
  const [meta, setMeta] = useState<Metadata>({
    title: item.title,
    caption: item.caption,
    altText: item.altText,
    folder: item.folder,
    tags: item.tags.join(", "),
    isMap: item.isMap,
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const active = !item.archived && !item.trashed;

  /** Runs a change; `close` for archive, trash and restore, which move it to another view. */
  const run = async (work: () => Promise<LibraryAssetDto>, done: string, close = false) => {
    setBusy(true);
    setProblem(null);
    try {
      const next = await work();
      toast.show({ title: done, tone: "ok" });
      onChanged(close ? null : next);
    } catch (caught) {
      setProblem(errorMessage(caught, "That didn't work."));
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(
      () =>
        apiFetch<LibraryAssetDto>(`/library-assets/${item.id}`, {
          method: "PATCH",
          body: {
            expectedVersion: item.version,
            title: meta.title.trim(),
            caption: meta.caption,
            altText: meta.altText,
            folder: meta.folder.trim(),
            tags: tagList(meta.tags),
            isMap: meta.isMap,
          },
        }),
      "Image saved",
    );

  const lifecycle = (action: "archive" | "unarchive" | "trash" | "restore", done: string) =>
    run(
      () =>
        apiFetch<LibraryAssetDto>(`/library-assets/${item.id}/lifecycle`, {
          method: "POST",
          body: { action, expectedVersion: item.version },
        }),
      done,
      true,
    );

  const unlink = (kind: "entry" | "scene", id: string) =>
    run(
      () =>
        apiFetch<LibraryAssetDto>(`/library-assets/${item.id}/links`, {
          method: "DELETE",
          body: kind === "entry" ? { entryId: id } : { sceneId: id },
        }),
      "No longer shown there",
    );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={item.title}
      description={`${item.width.toLocaleString()} × ${item.height.toLocaleString()} px · ${formatBytes(item.storedBytes)} stored · ${item.scope.title}`}
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <figure className="flex flex-col gap-1">
          <a
            href={libraryImageUrl(item.assetId, "original")}
            target="_blank"
            rel="noopener"
            className="flex justify-center rounded bg-sunken"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image */}
            <img
              src={libraryImageUrl(item.assetId, "preview")}
              alt={item.altText || item.title}
              className="max-h-[50vh] max-w-full object-contain"
            />
          </a>
          <figcaption className="text-xs text-ink-muted">
            Select the image to open it at full size.
          </figcaption>
        </figure>
        {canWrite && active ? (
          <MetadataFields value={meta} folders={folders} onChange={setMeta} />
        ) : (
          <>
            {item.caption && <p>{item.caption}</p>}
            {item.tags.length > 0 && <p className="text-ink-muted">Tags: {item.tags.join(", ")}</p>}
          </>
        )}
        <section aria-labelledby={`links-${item.id}`} className="flex flex-col gap-1">
          <h3 id={`links-${item.id}`} className="font-medium">
            Shown with
          </h3>
          {item.links.length === 0 ? (
            <p className="text-ink-muted">
              Nothing yet. Open a Codex entry or a scene and choose “Show an image”.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {item.links.map((link) => (
                <li key={`${link.kind}-${link.id}`} className="flex items-center gap-2">
                  <span>
                    {link.kind === "entry" ? "Codex" : "Scene"}: {link.title}
                  </span>
                  {canWrite && (
                    <Button
                      variant="ghost"
                      aria-label={`Remove ${link.kind === "entry" ? "Codex" : "scene"} link: ${link.title}`}
                      disabled={busy}
                      onClick={() => void unlink(link.kind, link.id)}
                    >
                      Remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
        {problem && (
          <p role="alert" className="text-danger">
            {problem}
          </p>
        )}
        {canWrite && (
          <div className="flex flex-wrap justify-end gap-2">
            {item.trashed ? (
              <>
                {canPurge && (
                  <Button variant="danger" onClick={onPurge} disabled={busy}>
                    Delete permanently…
                  </Button>
                )}
                <Button onClick={() => void lifecycle("restore", "Image restored")} disabled={busy}>
                  Restore
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  onClick={() => void lifecycle("trash", "Moved to the trash")}
                  disabled={busy}
                >
                  Move to trash
                </Button>
                <Button
                  variant="ghost"
                  onClick={() =>
                    void lifecycle(
                      item.archived ? "unarchive" : "archive",
                      item.archived ? "Image unarchived" : "Image archived",
                    )
                  }
                  disabled={busy}
                >
                  {item.archived ? "Unarchive" : "Archive"}
                </Button>
                {active && (
                  <Button onClick={() => void save()} disabled={busy}>
                    Save
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
