import "server-only";
import { createHash } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import sharp from "sharp";
import { ApiError } from "@/server/http/errors.ts";
import { COVER_ACCEPT, COVER_MAX_BYTES, type Crop } from "@/shared/schemas/library.ts";

// Cover image pipeline (LIB-002, FND-021). The upload is trusted for nothing: its type is
// read from the file signature, decoding is bounded, EXIF orientation is applied and all
// metadata (GPS, camera, comments) is dropped by re-encoding. What we keep:
//   original — the oriented image, longest side ≤ 3000 px (lets the owner re-crop later)
//   cover    — the 2:3 crop at 600×900
//   thumb    — the 2:3 crop at 240×360

export const ORIGINAL_MAX_SIDE = 3000;
export const COVER_SIZE = { width: 600, height: 900 } as const;
export const THUMB_SIZE = { width: 240, height: 360 } as const;
const MAX_INPUT_PIXELS = 50_000_000;
const ASPECT_TOLERANCE = 0.02;

/** A picture shape: covers are 2:3, Codex thumbnails square (ADR-057). */
interface Shape {
  aspect: number;
  cover: { width: number; height: number };
  thumb: { width: number; height: number };
  min: { width: number; height: number };
  name: string;
}
const COVER_SHAPE: Shape = {
  aspect: 2 / 3,
  cover: COVER_SIZE,
  thumb: THUMB_SIZE,
  min: { width: 60, height: 90 },
  name: "a cover",
};
export const SQUARE_SIZE = { width: 512, height: 512 } as const;
export const SQUARE_THUMB_SIZE = { width: 128, height: 128 } as const;
const SQUARE_SHAPE: Shape = {
  aspect: 1,
  cover: SQUARE_SIZE,
  thumb: SQUARE_THUMB_SIZE,
  min: { width: 48, height: 48 },
  name: "a picture",
};

export interface ProcessedCover {
  original: Buffer;
  cover: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  crop: Crop;
  sha256: string;
  bytes: number;
  variants: Record<"cover" | "thumb", { width: number; height: number; bytes: number }>;
}

/** Bytes on disk for a processed picture: the original and its derived images (ADR-124). */
export function storedBytesOf(processed: {
  bytes: number;
  variants: Record<string, { bytes: number }>;
}): number {
  return Object.values(processed.variants).reduce((sum, v) => sum + v.bytes, processed.bytes);
}

function invalidImage(message: string): ApiError {
  return new ApiError("invalid_request", message, {
    details: { issues: [{ path: "file", message }] },
  });
}

/** The largest centred 2:3 rectangle inside a width × height image. */
export function defaultCrop(width: number, height: number, aspect = COVER_SHAPE.aspect): Crop {
  if (width / height > aspect) {
    const cropWidth = Math.max(1, Math.round(height * aspect));
    return { x: Math.floor((width - cropWidth) / 2), y: 0, width: cropWidth, height };
  }
  const cropHeight = Math.max(1, Math.round(width / aspect));
  return { x: 0, y: Math.floor((height - cropHeight) / 2), width, height: cropHeight };
}

/** Checks a crop lies inside the image and is (close to) 2:3. */
export function validateCrop(
  crop: Crop,
  width: number,
  height: number,
  aspect = COVER_SHAPE.aspect,
): void {
  if (crop.x + crop.width > width || crop.y + crop.height > height) {
    throw new ApiError("invalid_request", "The crop goes outside the image.", {
      details: { issues: [{ path: "crop", message: "Outside the image bounds." }] },
    });
  }
  if (Math.abs(crop.width / crop.height - aspect) > ASPECT_TOLERANCE) {
    const shape = aspect === 1 ? "a square" : "a 2:3 shape";
    throw new ApiError("invalid_request", `This picture is cropped to ${shape}.`, {
      details: { issues: [{ path: "crop", message: `Must be ${shape}.` }] },
    });
  }
}

async function derive(original: Buffer, crop: Crop, shape: Shape) {
  const cropped = () =>
    sharp(original, { limitInputPixels: MAX_INPUT_PIXELS }).extract({
      left: crop.x,
      top: crop.y,
      width: crop.width,
      height: crop.height,
    });
  const cover = await cropped().resize(shape.cover).webp({ quality: 85 }).toBuffer();
  const thumb = await cropped().resize(shape.thumb).webp({ quality: 80 }).toBuffer();
  return { cover, thumb };
}

/** Validates and processes an uploaded cover. Throws 400 for anything that isn't a usable image. */
export async function processCoverUpload(upload: Buffer, crop?: Crop): Promise<ProcessedCover> {
  return processUpload(upload, COVER_SHAPE, crop);
}

/** The same pipeline for a square Codex thumbnail (centre crop). */
export async function processSquareUpload(upload: Buffer, crop?: Crop): Promise<ProcessedCover> {
  return processUpload(upload, SQUARE_SHAPE, crop);
}

async function processUpload(upload: Buffer, shape: Shape, crop?: Crop): Promise<ProcessedCover> {
  if (upload.length === 0) throw invalidImage("The file is empty.");
  if (upload.length > COVER_MAX_BYTES) {
    throw new ApiError("payload_too_large", "Pictures can be up to 10 MB.");
  }
  const sniffed = await fileTypeFromBuffer(upload);
  if (!sniffed || !(COVER_ACCEPT as readonly string[]).includes(sniffed.mime)) {
    throw invalidImage("Choose a JPEG, PNG or WebP image.");
  }

  let original: Buffer;
  let width: number;
  let height: number;
  try {
    const { data, info } = await sharp(upload, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: "error",
    })
      .autoOrient()
      .resize({
        width: ORIGINAL_MAX_SIDE,
        height: ORIGINAL_MAX_SIDE,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 90 })
      .toBuffer({ resolveWithObject: true });
    original = data;
    width = info.width;
    height = info.height;
  } catch {
    throw invalidImage("This image could not be read. It may be damaged or too large.");
  }
  if (width < shape.min.width || height < shape.min.height) {
    throw invalidImage(`The image is too small for ${shape.name}.`);
  }

  return finish(original, width, height, crop ?? defaultCrop(width, height, shape.aspect), shape);
}

/** Re-crops a stored original (already validated when it was uploaded). */
export async function recropOriginal(
  original: Buffer,
  crop: Crop,
  shape: "cover" | "square" = "cover",
): Promise<ProcessedCover> {
  const meta = await sharp(original, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  return finish(
    original,
    meta.width,
    meta.height,
    crop,
    shape === "cover" ? COVER_SHAPE : SQUARE_SHAPE,
  );
}

async function finish(
  original: Buffer,
  width: number,
  height: number,
  crop: Crop,
  shape: Shape,
): Promise<ProcessedCover> {
  validateCrop(crop, width, height, shape.aspect);
  const { cover, thumb } = await derive(original, crop, shape);
  return {
    original,
    cover,
    thumb,
    width,
    height,
    crop,
    sha256: createHash("sha256").update(original).digest("hex"),
    bytes: original.length,
    variants: {
      cover: { ...shape.cover, bytes: cover.length },
      thumb: { ...shape.thumb, bytes: thumb.length },
    },
  };
}

/**
 * A stored original brought back by a project bundle import (ADR-070). The bytes are kept
 * as they are when they are a WebP this pipeline could have written (no larger than the
 * original limit, readable, big enough); anything else goes through the full upload path
 * and is re-encoded. A crop that does not fit falls back to the centred default.
 */
export async function processImportedOriginal(
  original: Buffer,
  kind: "cover" | "square",
  crop: Crop | null,
): Promise<ProcessedCover> {
  const shape = kind === "cover" ? COVER_SHAPE : SQUARE_SHAPE;
  const sniffed = await fileTypeFromBuffer(original);
  let meta: { width: number; height: number } | null = null;
  if (sniffed?.mime === "image/webp" && original.length <= COVER_MAX_BYTES) {
    try {
      const info = await sharp(original, {
        limitInputPixels: MAX_INPUT_PIXELS,
        failOn: "error",
      }).metadata();
      meta = { width: info.width, height: info.height };
    } catch {
      meta = null;
    }
  }
  if (
    !meta ||
    meta.width > ORIGINAL_MAX_SIDE ||
    meta.height > ORIGINAL_MAX_SIDE ||
    meta.width < shape.min.width ||
    meta.height < shape.min.height
  ) {
    return processUpload(original, shape);
  }
  let chosen = crop ?? defaultCrop(meta.width, meta.height, shape.aspect);
  try {
    validateCrop(chosen, meta.width, meta.height, shape.aspect);
  } catch {
    chosen = defaultCrop(meta.width, meta.height, shape.aspect);
  }
  return finish(original, meta.width, meta.height, chosen, shape);
}
