import "server-only";
import { createHash } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import sharp, { type Metadata } from "sharp";
import { ApiError } from "@/server/http/errors.ts";
import {
  LIBRARY_IMAGE_ACCEPT,
  LIBRARY_IMAGE_MAX_BYTES,
  LIBRARY_IMAGE_MAX_SIDE,
} from "@/shared/schemas/assets.ts";

// Library images and maps (ADR-122). Nothing about the upload is trusted: the type comes from
// the file's signature (PNG, JPEG, WebP, GIF; never SVG), the size is read from the header
// before decoding and decoding is bounded. Everything is re-encoded, which applies EXIF
// orientation and drops all metadata (GPS, camera, comments). A GIF keeps its first frame.
//   original — full size, WebP at high quality (maps stay legible when zoomed)
//   preview  — longest side ≤ 1600 px
//   thumb    — longest side ≤ 320 px

const MAX_INPUT_PIXELS = 100_000_000;
export const PREVIEW_SIDE = 1600;
export const THUMB_SIDE = 320;

export interface ProcessedLibraryImage {
  original: Buffer;
  preview: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
  /** SHA-256 of the uploaded file as sent, to find duplicates. */
  uploadSha256: string;
  /** The type the file really is (from its signature). */
  sourceMime: string;
  bytes: number;
  variants: Record<"preview" | "thumb", { width: number; height: number; bytes: number }>;
}

function invalid(message: string): ApiError {
  return new ApiError("invalid_request", message, {
    details: { issues: [{ path: "file", message }] },
  });
}

export function uploadHash(upload: Buffer): string {
  return createHash("sha256").update(upload).digest("hex");
}

/** Checks the type and size without decoding the image. */
export async function checkLibraryImage(upload: Buffer): Promise<string> {
  if (upload.length === 0) throw invalid("The file is empty.");
  if (upload.length > LIBRARY_IMAGE_MAX_BYTES)
    throw new ApiError("payload_too_large", "Images can be up to 25 MB.");
  const sniffed = await fileTypeFromBuffer(upload);
  if (!sniffed || !(LIBRARY_IMAGE_ACCEPT as readonly string[]).includes(sniffed.mime))
    throw invalid("Choose a PNG, JPEG, WebP or GIF image. SVG files aren't accepted.");
  let meta: Metadata;
  try {
    meta = await sharp(upload, { limitInputPixels: false }).metadata();
  } catch {
    throw invalid("This image could not be read. It may be damaged.");
  }
  const width = meta.width;
  const height = meta.pageHeight ?? meta.height;
  if (!width || !height) throw invalid("This image could not be read. It may be damaged.");
  if (width > LIBRARY_IMAGE_MAX_SIDE || height > LIBRARY_IMAGE_MAX_SIDE)
    throw invalid(
      `Images can be up to ${LIBRARY_IMAGE_MAX_SIDE.toLocaleString("en")} pixels on each side.`,
    );
  if (width * height > MAX_INPUT_PIXELS)
    throw invalid("This image has too many pixels. Make it smaller and try again.");
  return sniffed.mime;
}

export async function processLibraryImage(upload: Buffer): Promise<ProcessedLibraryImage> {
  const sourceMime = await checkLibraryImage(upload);
  const base = () =>
    sharp(upload, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", pages: 1 }).autoOrient();
  try {
    const original = await base().webp({ quality: 92 }).toBuffer({ resolveWithObject: true });
    const sized = async (side: number, quality: number) =>
      base()
        .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
    const preview = await sized(PREVIEW_SIDE, 82);
    const thumb = await sized(THUMB_SIDE, 78);
    return {
      original: original.data,
      preview: preview.data,
      thumb: thumb.data,
      width: original.info.width,
      height: original.info.height,
      uploadSha256: uploadHash(upload),
      sourceMime,
      bytes: original.data.length,
      variants: {
        preview: {
          width: preview.info.width,
          height: preview.info.height,
          bytes: preview.data.length,
        },
        thumb: { width: thumb.info.width, height: thumb.info.height, bytes: thumb.data.length },
      },
    };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid("This image could not be read. It may be damaged or too large.");
  }
}
