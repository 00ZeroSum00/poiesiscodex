import { db } from "@/server/db/client.ts";
import { authedRoute, json, readMultipart, readQuery } from "@/server/http/api.ts";
import { ApiError } from "@/server/http/errors.ts";
import { listLibraryAssets, uploadLibraryAsset } from "@/server/services/assets/library.ts";
import {
  LIBRARY_IMAGE_MAX_BYTES,
  libraryAssetListQuerySchema,
  libraryUploadFieldsSchema,
} from "@/shared/schemas/assets.ts";

// Asset library: images and maps (ADR-122).

export const GET = authedRoute(async ({ req, actor }) =>
  listLibraryAssets(db, actor, readQuery(req, libraryAssetListQuerySchema)),
);

const MAX_BODY = LIBRARY_IMAGE_MAX_BYTES + 64 * 1024;

/** The file's name, for display only: control characters dropped, never used in a path. */
function displayName(name: string): string {
  let shown = "";
  for (const char of Array.from(name)) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) shown += char;
  }
  return shown.trim().slice(0, 255) || "image";
}

export const POST = authedRoute(
  async ({ req, actor, requestId }) => {
    const form = await readMultipart(req, MAX_BODY);
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("invalid_request", "Choose an image file.", {
        details: { issues: [{ path: "file", message: "Missing file." }] },
      });
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of form)
      if (key !== "file" && typeof value === "string") fields[key] = value;
    const parsed = libraryUploadFieldsSchema.safeParse(fields);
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
    const created = await uploadLibraryAsset(
      db,
      actor,
      {
        file: Buffer.from(await file.arrayBuffer()),
        originalName: displayName(file.name),
        fields: parsed.data,
      },
      { requestId },
    );
    return json(created, { status: 201 });
  },
  { body: "multipart", maxBodyBytes: MAX_BODY },
);
