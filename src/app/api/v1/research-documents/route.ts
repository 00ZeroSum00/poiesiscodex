import { db } from "@/server/db/client.ts";
import { authedRoute, json, readMultipart, readQuery } from "@/server/http/api.ts";
import { ApiError } from "@/server/http/errors.ts";
import { listResearch, uploadResearch } from "@/server/services/research/library.ts";
import {
  RESEARCH_MAX_BYTES,
  researchListQuerySchema,
  researchUploadFieldsSchema,
} from "@/shared/schemas/research.ts";

// Research library (ADR-123).

export const GET = authedRoute(async ({ req, actor }) =>
  listResearch(db, actor, readQuery(req, researchListQuerySchema)),
);

const MAX_BODY = RESEARCH_MAX_BYTES + 64 * 1024;

/** A document with its citation details; its text is extracted afterwards by the job worker. */
export const POST = authedRoute(
  async ({ req, actor, requestId }) => {
    const form = await readMultipart(req, MAX_BODY);
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("invalid_request", "Choose a file.", {
        details: { issues: [{ path: "file", message: "Missing file." }] },
      });
    }
    const fields: Record<string, string> = {};
    for (const [key, value] of form)
      if (key !== "file" && typeof value === "string") fields[key] = value;
    const parsed = researchUploadFieldsSchema.safeParse(fields);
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
    const created = await uploadResearch(
      db,
      actor,
      {
        file: Buffer.from(await file.arrayBuffer()),
        // Display only: cleaned by the service, never used in a path.
        originalName: file.name,
        fields: parsed.data,
      },
      { requestId },
    );
    return json(created, { status: 201 });
  },
  { body: "multipart", maxBodyBytes: MAX_BODY },
);
