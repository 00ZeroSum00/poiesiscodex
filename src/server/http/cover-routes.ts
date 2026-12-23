import "server-only";
import { z } from "zod";
import { authedRoute, idParam, readJson, readMultipart } from "@/server/http/api.ts";
import { ApiError } from "@/server/http/errors.ts";
import { db } from "@/server/db/client.ts";
import { recropCover, removeCover, uploadCover } from "@/server/services/assets/covers.ts";
import { getNovel } from "@/server/services/library/novels.ts";
import { getSeries } from "@/server/services/library/series.ts";
import {
  COVER_MAX_BYTES,
  coverCropSchema,
  coverRemoveSchema,
  cropSchema,
} from "@/shared/schemas/library.ts";

// PUT (upload), PATCH (re-crop / alt text) and DELETE for a novel's or series' cover.
// Each returns the updated novel or series.

const uploadFields = z.strictObject({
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

export function coverRoutes(type: "novel" | "series", param: string) {
  const reload = (actor: Parameters<typeof getNovel>[1], id: string) =>
    type === "novel" ? getNovel(db, actor, id) : getSeries(db, actor, id);

  const PUT = authedRoute(
    async ({ req, actor, params, requestId }) => {
      const id = idParam(params, param);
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
      const parsed = uploadFields.safeParse(fields);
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
      await uploadCover(
        db,
        actor,
        { type, id },
        {
          file: Buffer.from(await file.arrayBuffer()),
          originalName: file.name,
          expectedVersion: parsed.data.expectedVersion,
          ...(parsed.data.altText === undefined ? {} : { altText: parsed.data.altText }),
          ...(parsed.data.crop === undefined ? {} : { crop: parsed.data.crop }),
        },
        { requestId },
      );
      return reload(actor, id);
    },
    { body: "multipart", maxBodyBytes: COVER_MAX_BYTES + 64 * 1024 },
  );

  const PATCH = authedRoute(async ({ req, actor, params, requestId }) => {
    const id = idParam(params, param);
    const input = await readJson(req, coverCropSchema);
    await recropCover(
      db,
      actor,
      { type, id },
      {
        crop: input.crop,
        expectedVersion: input.expectedVersion,
        ...(input.altText === undefined ? {} : { altText: input.altText }),
      },
      { requestId },
    );
    return reload(actor, id);
  });

  const DELETE = authedRoute(async ({ req, actor, params, requestId }) => {
    const id = idParam(params, param);
    const input = await readJson(req, coverRemoveSchema);
    await removeCover(db, actor, { type, id }, input, { requestId });
    return reload(actor, id);
  });

  return { PUT, PATCH, DELETE };
}
