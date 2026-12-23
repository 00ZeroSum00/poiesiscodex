import "server-only";
import { z } from "zod";
import { db } from "@/server/db/client.ts";
import { authedRoute, idParam, json, readMultipart, readQuery } from "@/server/http/api.ts";
import { ApiError } from "@/server/http/errors.ts";
import { exportBundle } from "@/server/services/bundle/export.ts";
import { BUNDLE_MAX_BYTES } from "@/server/services/bundle/format.ts";
import { checkBundle, importBundle } from "@/server/services/bundle/import.ts";

// Project bundles (IO-003, IO-004, ADR-070): download a novel or a series, and check or
// import an uploaded bundle as a new project.

export function bundleDownload(kind: "novel" | "series", param: string) {
  return authedRoute(async ({ actor, params, requestId }) => {
    const file = await exportBundle(db, actor, { kind, id: idParam(params, param) }, requestId);
    return new Response(new Uint8Array(file.body), {
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${file.fileName}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
        "x-content-type-options": "nosniff",
      },
    });
  });
}

const importQuery = z.object({ mode: z.enum(["check", "import"]).default("check") });

export const importUpload = authedRoute(
  async ({ req, actor, requestId }) => {
    const { mode } = readQuery(req, importQuery);
    const form = await readMultipart(req, BUNDLE_MAX_BYTES + 64 * 1024);
    const file = form.get("file");
    if (!(file instanceof File)) {
      throw new ApiError("invalid_request", "Choose a project bundle file.", {
        details: { issues: [{ path: "file", message: "Missing file." }] },
      });
    }
    const buffer = Buffer.from(await file.arrayBuffer());
    if (mode === "check") return checkBundle(db, actor, buffer);
    return json(await importBundle(db, actor, buffer, requestId), { status: 201 });
  },
  { body: "multipart", maxBodyBytes: BUNDLE_MAX_BYTES + 64 * 1024 },
);
