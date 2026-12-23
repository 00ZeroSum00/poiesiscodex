"use client";

import { ImagePlus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Dialog } from "@/components/ui/dialog.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { apiFetch, errorMessage } from "@/features/api/client.ts";
import { libraryImageUrl, type LibraryAssetDto } from "@/shared/schemas/assets.ts";

// Images shown with a Codex entry or a scene (ADR-122): chosen from the library images this
// novel can see (its own, its series' and the whole library's). Removing one only stops
// showing it here; the image stays in the library.

type Target = { entryId: string } | { sceneId: string };

export function LinkedImages({
  novelId,
  target,
  canWrite,
  label,
}: {
  novelId: string;
  target: Target;
  canWrite: boolean;
  /** What the images belong to, for names: "this entry" or "this scene". */
  label: string;
}) {
  const toast = useToast();
  const [items, setItems] = useState<LibraryAssetDto[] | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const query = "entryId" in target ? `entryId=${target.entryId}` : `sceneId=${target.sceneId}`;

  const load = useCallback(async () => {
    try {
      setItems(await apiFetch<LibraryAssetDto[]>(`/library-assets?${query}`));
    } catch {
      setItems([]);
    }
  }, [query]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch for this target
    void load();
  }, [load]);

  const setLinked = async (item: LibraryAssetDto, linked: boolean) => {
    setBusy(true);
    try {
      await apiFetch(`/library-assets/${item.id}/links`, {
        method: linked ? "PUT" : "DELETE",
        body: target,
      });
      await load();
    } catch (caught) {
      toast.show({ title: errorMessage(caught, "That didn't work."), tone: "danger" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label={`Images for ${label}`} className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Images</h3>
        {canWrite && (
          <Button
            variant="ghost"
            icon={<ImagePlus size={14} aria-hidden />}
            onClick={() => {
              setChoosing(true);
            }}
          >
            Show an image
          </Button>
        )}
      </div>
      {items && items.length === 0 && (
        <p className="text-xs text-ink-muted">None yet. Images come from Library → Images.</p>
      )}
      {items && items.length > 0 && (
        <ul className="grid grid-cols-2 gap-2">
          {items.map((item) => (
            <li key={item.id} className="flex flex-col gap-1">
              <a
                href={libraryImageUrl(item.assetId, "original")}
                target="_blank"
                rel="noopener"
                className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded bg-sunken"
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- authenticated API image */}
                <img
                  src={libraryImageUrl(item.assetId, "thumb")}
                  alt={item.altText || item.title}
                  loading="lazy"
                  className="max-h-full max-w-full object-contain"
                />
              </a>
              <span className="text-xs break-words">{item.title}</span>
              {canWrite && (
                <Button
                  variant="ghost"
                  className="self-start"
                  aria-label={`Remove ${item.title} from ${label}`}
                  disabled={busy}
                  onClick={() => void setLinked(item, false)}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {choosing && (
        <ChooseImage
          novelId={novelId}
          exclude={new Set((items ?? []).map((i) => i.id))}
          label={label}
          onClose={() => {
            setChoosing(false);
          }}
          onChoose={(item) => {
            setChoosing(false);
            void setLinked(item, true);
          }}
        />
      )}
    </section>
  );
}

function ChooseImage({
  novelId,
  exclude,
  label,
  onClose,
  onChoose,
}: {
  novelId: string;
  exclude: Set<string>;
  label: string;
  onClose: () => void;
  onChoose: (item: LibraryAssetDto) => void;
}) {
  const [items, setItems] = useState<LibraryAssetDto[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<LibraryAssetDto[]>(`/library-assets?novelId=${novelId}`)
      .then(setItems)
      .catch((caught: unknown) => {
        setError(errorMessage(caught, "Images could not be loaded."));
      });
  }, [novelId]);

  const needle = q.trim().toLowerCase();
  const shown = (items ?? []).filter(
    (item) =>
      !exclude.has(item.id) &&
      (!needle ||
        [item.title, item.caption, ...item.tags].some((t) => t.toLowerCase().includes(needle))),
  );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={`Show an image with ${label}`}
      description="Images of this novel, its series and the whole library."
      wide
    >
      <div className="flex flex-col gap-3 text-sm">
        <label className="flex flex-col gap-1">
          <span className="font-medium">Find</span>
          <input
            type="search"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
            }}
            className="h-9 rounded-[var(--radius-control)] border border-control-rule bg-paper px-2"
          />
        </label>
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {items && shown.length === 0 && (
          <p className="text-ink-muted">
            {items.length === 0 ? "No images yet. Add some in Library → Images." : "No match."}
          </p>
        )}
        {shown.length > 0 && (
          <ul aria-label="Images to choose from" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {shown.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => {
                    onChoose(item);
                  }}
                  className="flex w-full flex-col gap-1 rounded border border-rule p-1 text-left hover:border-accent"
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
                  <span className="text-xs break-words">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}
