import { z } from "zod";
import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readJson, readMultipart } from "@/server/http/api.ts";
import { ApiError } from "@/server/http/errors.ts";
import { recropEntryThumbnail, uploadEntryThumbnail } from "@/server/services/codex/thumbnails.ts";
import { COVER_MAX_BYTES, coverCropSchema, cropSchema } from "@/shared/schemas/library.ts";

// Upload a square picture for an entry, optionally with a crop (CDX-002); PATCH re-crops it.
// Removal: PATCH the entry with thumbnailAssetId null.

const fieldsSchema = z.strictObject({
  expectedVersion: z.coerce.number().int().min(1),
  altText: z.string().trim().max(500).optional(),
  crop: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (value === undefined || value === "") return undefined;
      try {
        return cropSchema.parse(JSON.parse(value));
      } catch {
        ctx.addIssue({ code: "custom", message: "Invalid crop." });
        return z.NEVER;
      }
    }),
});

export const PUT = authedRoute(
  async ({ req, actor, params, requestId }) => {
    const form = await readMultipart(req, COVER_MAX_BYTES + 64 * 1024);
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("invalid_request", "Choose an image file.", {
        details: { issues: [{ path: "file", message: "Missing file." }] },
      });
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of form)
      if (key !== "file" && typeof value === "string") fields[key] = value;
    const parsed = fieldsSchema.safeParse(fields);
    if (!parsed.success) {
      throw new ApiError("invalid_request", "Some fields are missing or invalid.", {
        details: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.message,
          })),
        },
      });
    }
    return uploadEntryThumbnail(
      db,
      actor,
      idParam(params, "entryId"),
      {
        file: Buffer.from(await file.arrayBuffer()),
        originalName: file.name,
        expectedVersion: parsed.data.expectedVersion,
        ...(parsed.data.altText === undefined ? {} : { altText: parsed.data.altText }),
        ...(parsed.data.crop === undefined ? {} : { crop: parsed.data.crop }),
      },
      { requestId },
    );
  },
  { body: "multipart", maxBodyBytes: COVER_MAX_BYTES + 64 * 1024 },
);

/** A new square crop (and/or alt text) of the current picture, from its stored original. */
export const PATCH = authedRoute(async ({ req, actor, params, requestId }) => {
  const input = await readJson(req, coverCropSchema);
  return recropEntryThumbnail(
    db,
    actor,
    idParam(params, "entryId"),
    {
      crop: input.crop,
      expectedVersion: input.expectedVersion,
      ...(input.altText === undefined ? {} : { altText: input.altText }),
    },
    { requestId },
  );
});
