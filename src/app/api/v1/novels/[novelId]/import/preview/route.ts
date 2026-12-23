import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, readMultipart } from "@/server/http/api.ts";
import { ApiError } from "@/server/http/errors.ts";
import { previewImport } from "@/server/services/import/import.ts";
import { IMPORT_MAX_BYTES } from "@/shared/schemas/import.ts";

const MAX_BODY = IMPORT_MAX_BYTES + 64 * 1024;

/** Reads a file and shows what would be imported; stores the original (IO-005, IO-006). */
export const POST = authedRoute(
  async ({ req, actor, params }) => {
    const form = await readMultipart(req, MAX_BODY);
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("invalid_request", "Choose a file to import.", {
        details: { issues: [{ path: "file", message: "Missing file." }] },
      });
    }
    return Response.json(
      await previewImport(db, actor, idParam(params, "novelId"), {
        bytes: Buffer.from(await file.arrayBuffer()),
        name: file.name,
      }),
      { status: 201 },
    );
  },
  { body: "multipart", maxBodyBytes: MAX_BODY },
);
