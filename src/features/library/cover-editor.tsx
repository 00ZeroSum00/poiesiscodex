"use client";

import { ImagePlus, Crop as CropIcon, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog.tsx";
import { TextField } from "@/components/ui/field.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { ApiClientError, apiFetch, errorMessage } from "@/features/api/client.ts";
import { CoverArt } from "@/features/library/cover-art.tsx";
import {
  COVER_ACCEPT,
  COVER_MAX_BYTES,
  type CoverDto,
  type Crop,
} from "@/shared/schemas/library.ts";

// Cover upload, crop and removal for a novel or a series (LIB-002). The crop dialog uses
// two plain range sliders (zoom, horizontal and vertical position) instead of dragging, so
// it works with a keyboard, a screen reader and touch alike. The server re-checks
// everything: type by file signature, size, dimensions and the 2:3 crop.

const ORIGINAL_MAX_SIDE = 3000; // must match the server's stored-original limit

/** Covers are 2:3; Codex pictures square (the server's shapes, ADR-057). */
export interface PictureShape {
  aspect: number;
  minWidth: number;
  minHeight: number;
  noun: string;
  ratio: string;
  previewClass: string;
}
export const COVER_PICTURE: PictureShape = {
  aspect: 2 / 3,
  minWidth: 60,
  minHeight: 90,
  noun: "cover",
  ratio: "2:3",
  previewClass: "aspect-[2/3] w-40",
};
export const SQUARE_PICTURE: PictureShape = {
  aspect: 1,
  minWidth: 48,
  minHeight: 48,
  noun: "picture",
  ratio: "square",
  previewClass: "aspect-square w-40",
};

interface Geometry {
  /** Image size in the stored original's pixel space. */
  width: number;
  height: number;
}

interface CropState {
  zoom: number;
  px: number; // 0..1 horizontal position
  py: number; // 0..1 vertical position
}

/** The largest rectangle of the shape's aspect that fits the image. */
function baseSize({ width, height }: Geometry, aspect: number) {
  return width / height > aspect
    ? { w: Math.floor(height * aspect), h: height }
    : { w: width, h: Math.floor(width / aspect) };
}

export function maxZoom(geometry: Geometry, shape: PictureShape = COVER_PICTURE): number {
  return Math.max(1, Math.min(4, baseSize(geometry, shape.aspect).w / shape.minWidth));
}

/** Crop rectangle (integer pixels, inside the image, in the shape's aspect) for a slider state. */
export function cropFor(
  geometry: Geometry,
  state: CropState,
  shape: PictureShape = COVER_PICTURE,
): Crop {
  const base = baseSize(geometry, shape.aspect);
  const width = Math.min(base.w, Math.max(shape.minWidth, Math.floor(base.w / state.zoom)));
  const height = Math.min(geometry.height, Math.round(width / shape.aspect));
  return {
    x: Math.round((geometry.width - width) * state.px),
    y: Math.round((geometry.height - height) * state.py),
    width,
    height,
  };
}

/** Slider state that reproduces an existing crop. */
export function stateFor(
  geometry: Geometry,
  crop: Crop | null,
  shape: PictureShape = COVER_PICTURE,
): CropState {
  if (!crop) return { zoom: 1, px: 0.5, py: 0.5 };
  const base = baseSize(geometry, shape.aspect);
  const freeX = geometry.width - crop.width;
  const freeY = geometry.height - crop.height;
  return {
    zoom: Math.min(maxZoom(geometry, shape), Math.max(1, base.w / crop.width)),
    px: freeX > 0 ? crop.x / freeX : 0.5,
    py: freeY > 0 ? crop.y / freeY : 0.5,
  };
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  valueText,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  valueText: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="flex justify-between text-xs font-medium">
        <span>{label}</span>
        <span className="text-ink-muted">{valueText}</span>
      </label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={valueText}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
        className="accent-[var(--accent)]"
      />
    </div>
  );
}

export interface CropRequest {
  src: string;
  file: File | null; // null = re-crop of the stored original
  initial: Crop | null;
  altText: string;
}

export function CropDialog({
  request,
  onCancel,
  onSave,
  shape = COVER_PICTURE,
}: {
  request: CropRequest;
  onCancel: () => void;
  onSave: (crop: Crop, altText: string) => Promise<void>;
  shape?: PictureShape;
}) {
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const [state, setState] = useState<CropState>({ zoom: 1, px: 0.5, py: 0.5 });
  const [altText, setAltText] = useState(request.altText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(
        1,
        ORIGINAL_MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight),
      );
      // Floor so the crop always fits the server's resized original.
      const next = {
        width: Math.floor(image.naturalWidth * scale),
        height: Math.floor(image.naturalHeight * scale),
      };
      setGeometry(next);
      setState(stateFor(next, request.initial, shape));
    };
    image.onerror = () => {
      setError("This image could not be read. Choose a JPEG, PNG or WebP file.");
    };
    image.src = request.src;
  }, [request, shape]);

  const crop = geometry ? cropFor(geometry, state, shape) : null;
  const tooSmall =
    geometry !== null && (geometry.width < shape.minWidth || geometry.height < shape.minHeight);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={request.file ? `Crop the new ${shape.noun}` : `Adjust the ${shape.noun} crop`}
      description={`The ${shape.noun} is shown ${shape.ratio === "square" ? "square" : `at ${shape.ratio}`}. Use the sliders to choose the part of the image to show.`}
    >
      <div className="flex flex-col gap-4 sm:flex-row">
        <div
          role="img"
          aria-label={`${shape.noun[0]?.toUpperCase() ?? ""}${shape.noun.slice(1)} preview`}
          className={`mx-auto ${shape.previewClass} shrink-0 overflow-hidden rounded-[var(--radius-control)] border border-rule bg-surface`}
          style={
            geometry && crop
              ? {
                  backgroundImage: `url("${request.src}")`,
                  backgroundRepeat: "no-repeat",
                  backgroundSize: `${String((geometry.width / crop.width) * 100)}% ${String((geometry.height / crop.height) * 100)}%`,
                  backgroundPosition: `${String(state.px * 100)}% ${String(state.py * 100)}%`,
                }
              : undefined
          }
        />
        <div className="flex flex-1 flex-col gap-3">
          {geometry ? (
            <>
              <Slider
                label="Zoom"
                min={1}
                max={maxZoom(geometry, shape)}
                step={0.01}
                value={state.zoom}
                valueText={`${String(Math.round(state.zoom * 100))}%`}
                onChange={(zoom) => {
                  setState((current) => ({ ...current, zoom }));
                }}
              />
              <Slider
                label="Horizontal position"
                min={0}
                max={1}
                step={0.01}
                value={state.px}
                valueText={`${String(Math.round(state.px * 100))}% from left`}
                onChange={(px) => {
                  setState((current) => ({ ...current, px }));
                }}
              />
              <Slider
                label="Vertical position"
                min={0}
                max={1}
                step={0.01}
                value={state.py}
                valueText={`${String(Math.round(state.py * 100))}% from top`}
                onChange={(py) => {
                  setState((current) => ({ ...current, py }));
                }}
              />
            </>
          ) : error ? null : (
            <p role="status">Loading image…</p>
          )}
          <TextField
            label="Alt text"
            hint={`Describe the ${shape.noun} for screen readers.`}
            value={altText}
            maxLength={500}
            onChange={(event) => {
              setAltText(event.target.value);
            }}
          />
        </div>
      </div>
      {tooSmall ? (
        <p role="alert" className="mt-3 text-danger">
          This image is too small for a {shape.noun} (at least {shape.minWidth} × {shape.minHeight}{" "}
          pixels).
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          variant="primary"
          busy={busy}
          disabled={!crop || tooSmall}
          onClick={() => {
            if (!crop) return;
            setBusy(true);
            setError(null);
            onSave(crop, altText).catch((caught: unknown) => {
              setError(errorMessage(caught, `Couldn't save the ${shape.noun}.`));
              setBusy(false);
            });
          }}
        >
          Save {shape.noun}
        </Button>
      </div>
    </Dialog>
  );
}

export function CoverEditor<T extends { version: number; cover: CoverDto | null }>({
  endpoint,
  target,
  title,
  canWrite,
  onSaved,
}: {
  /** e.g. /novels/{id}/cover */
  endpoint: string;
  target: T;
  title: string;
  canWrite: boolean;
  onSaved: (updated: T) => void;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [request, setRequest] = useState<CropRequest | null>(null);

  useEffect(() => {
    const src = request?.file ? request.src : null;
    return () => {
      if (src) URL.revokeObjectURL(src);
    };
  }, [request]);

  function chooseFile(file: File | undefined) {
    if (!file) return;
    if (!(COVER_ACCEPT as readonly string[]).includes(file.type)) {
      toast.show({
        title: "Unsupported file",
        description: "Choose a JPEG, PNG or WebP image.",
        tone: "danger",
      });
      return;
    }
    if (file.size > COVER_MAX_BYTES) {
      toast.show({
        title: "File too large",
        description: "Covers can be up to 10 MB.",
        tone: "danger",
      });
      return;
    }
    setRequest({
      src: URL.createObjectURL(file),
      file,
      initial: null,
      altText: target.cover?.altText ?? "",
    });
  }

  async function save(crop: Crop, altText: string) {
    if (!request) return;
    let updated: T;
    try {
      if (request.file) {
        const form = new FormData();
        form.set("file", request.file);
        form.set("expectedVersion", String(target.version));
        form.set("altText", altText);
        form.set("crop", JSON.stringify(crop));
        updated = await apiFetch<T>(endpoint, { method: "PUT", body: form });
      } else {
        updated = await apiFetch<T>(endpoint, {
          method: "PATCH",
          body: { expectedVersion: target.version, crop, altText },
        });
      }
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "version_conflict") {
        throw new Error("This was changed somewhere else. Reload the page and try again.", {
          cause: error,
        });
      }
      throw error;
    }
    setRequest(null);
    toast.show({ title: "Cover saved", tone: "ok" });
    onSaved(updated);
  }

  const cover = target.cover;
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
      <CoverArt cover={cover} title={title} size="cover" className="w-36 shrink-0" />
      {canWrite ? (
        <div className="flex flex-col items-start gap-2">
          <input
            ref={input}
            type="file"
            accept={COVER_ACCEPT.join(",")}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(event) => {
              chooseFile(event.target.files?.[0]);
              event.target.value = "";
            }}
            data-testid="cover-file"
          />
          <Button
            icon={<ImagePlus size={16} aria-hidden />}
            onClick={() => {
              input.current?.click();
            }}
          >
            {cover ? "Replace cover" : "Upload cover"}
          </Button>
          {cover ? (
            <>
              <Button
                icon={<CropIcon size={16} aria-hidden />}
                onClick={() => {
                  setRequest({
                    src: `/api/v1/assets/${cover.assetId}/original`,
                    file: null,
                    initial: cover.crop,
                    altText: cover.altText,
                  });
                }}
              >
                Adjust crop
              </Button>
              <ConfirmDialog
                title="Remove the cover?"
                description="The placeholder cover is shown instead. You can upload a cover again at any time."
                confirmLabel="Remove cover"
                danger
                trigger={(open) => (
                  <Button variant="ghost" icon={<Trash2 size={16} aria-hidden />} onClick={open}>
                    Remove cover
                  </Button>
                )}
                onConfirm={async () => {
                  try {
                    const updated = await apiFetch<T>(endpoint, {
                      method: "DELETE",
                      body: { expectedVersion: target.version },
                    });
                    toast.show({ title: "Cover removed", tone: "ok" });
                    onSaved(updated);
                  } catch (error) {
                    toast.show({
                      title: "Couldn't remove the cover",
                      description: errorMessage(error),
                      tone: "danger",
                    });
                  }
                }}
              />
            </>
          ) : null}
          <p className="text-xs text-ink-muted">
            JPEG, PNG or WebP, up to 10 MB. Image details such as location are removed.
          </p>
        </div>
      ) : null}
      {request ? (
        <CropDialog
          request={request}
          onCancel={() => {
            setRequest(null);
          }}
          onSave={save}
        />
      ) : null}
    </div>
  );
}
