import "server-only";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import type { Actor } from "@/server/permissions/index.ts";
import {
  exportFileName,
  exportLayout,
  planExport,
  readPlannedProse,
} from "@/server/services/manuscript/export.ts";
import { manuscriptToPdf } from "@/server/services/manuscript/pdf/pdf.ts";
import type { PdfExportDto, PdfExportState } from "@/shared/schemas/export.ts";
import { pdfRequestSchema, type PdfRequest } from "@/shared/schemas/manuscript.ts";
import { paperFor } from "@/shared/schemas/pdf-page.ts";

// PDFs are made by the job worker (ADR-146): a long novel takes seconds, not milliseconds. The
// request is kept with who asked; the finished file stays for a day, then the maintenance
// sweep removes it. Permission is checked when asking, again when the text is read, and on
// every look at the result, which only the person who asked can see.

export const PDF_KEPT_MS = 24 * 60 * 60 * 1000;

const VIEW = {
  id: true,
  state: true,
  progress: true,
  fileName: true,
  pages: true,
  bytes: true,
  missing: true,
} as const;

function toDto(row: {
  id: string;
  state: string;
  progress: number;
  fileName: string;
  pages: number | null;
  bytes: number | null;
  missing: string;
}): PdfExportDto {
  return { ...row, state: row.state as PdfExportState, missing: Array.from(row.missing) };
}

/** Starts a PDF. An earlier one by the same person for this novel is dropped. */
export async function requestPdf(
  client: Db,
  actor: Actor,
  novelId: string,
  request: PdfRequest,
  requestId?: string,
): Promise<PdfExportDto> {
  const { novel, acts } = await planExport(client, actor, novelId, request);
  const workspaceId = actor.workspace?.id;
  if (!workspaceId) throw notFound();
  const paper = paperFor(request.layout, request.paper);
  const id = newId();
  return client.$transaction(async (tx) => {
    await tx.pdfExport.deleteMany({ where: { novelId, requestedById: actor.userId } });
    const row = await tx.pdfExport.create({
      data: {
        id,
        workspaceId,
        novelId,
        requestedById: actor.userId,
        request: { ...request, paper },
        fileName: exportFileName(novel.title, "pdf"),
        expiresAt: new Date(Date.now() + PDF_KEPT_MS),
      },
      select: VIEW,
    });
    await enqueueJob(tx, {
      type: "manuscript.pdf",
      scope: { exportId: id },
      workspaceId,
      idempotencyKey: `manuscript.pdf:${id}`,
      maxAttempts: 2,
    });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "manuscript.export",
      objectType: "novel",
      objectId: novelId,
      requestId,
      metadata: {
        format: "pdf",
        scope: request.scope,
        scenes: acts.reduce(
          (sum, act) => sum + act.chapters.reduce((n, chapter) => n + chapter.scenes.length, 0),
          0,
        ),
        beats: request.beats,
        excluded: request.excluded,
        acts: request.acts,
        subtitles: request.subtitles,
        summaries: request.summaries,
        layout: request.layout,
        paper,
      },
    });
    return toDto(row);
  });
}

/** One's own export of a novel one can (still) read. */
async function own(client: Db, actor: Actor, novelId: string, exportId: string) {
  const row = await client.pdfExport.findFirst({
    where: {
      id: exportId,
      novelId,
      requestedById: actor.userId,
      workspaceId: actor.workspace?.id ?? "",
      expiresAt: { gt: new Date() },
    },
    select: VIEW,
  });
  if (!row) throw notFound();
  return row;
}

export async function getPdf(client: Db, actor: Actor, novelId: string, exportId: string) {
  return toDto(await own(client, actor, novelId, exportId));
}

export async function readPdfFile(
  client: Db,
  actor: Actor,
  novelId: string,
  exportId: string,
): Promise<{ fileName: string; data: Uint8Array<ArrayBuffer> }> {
  const row = await own(client, actor, novelId, exportId);
  const { data } = await client.pdfExport.findUniqueOrThrow({
    where: { id: row.id },
    select: { data: true },
  });
  if (row.state !== "ready" || !data) throw new ApiError("conflict", "This PDF is not ready yet.");
  return { fileName: row.fileName, data: new Uint8Array(data) };
}

/** Stops one being made, or removes a finished one. */
export async function removePdf(client: Db, actor: Actor, novelId: string, exportId: string) {
  const row = await own(client, actor, novelId, exportId);
  await client.pdfExport.deleteMany({ where: { id: row.id } });
  return { removed: true };
}

export async function removeExpiredPdfs(client: Db, now: Date): Promise<number> {
  return (await client.pdfExport.deleteMany({ where: { expiresAt: { lte: now } } })).count;
}

class Removed extends Error {}

/** The job: reads the text as it is now and makes the file. `last`: no further try follows. */
export async function runPdfExport(
  client: Db,
  exportId: string,
  last: boolean,
): Promise<Record<string, unknown>> {
  const row = await client.pdfExport.findUnique({
    where: { id: exportId },
    select: {
      id: true,
      novelId: true,
      workspaceId: true,
      state: true,
      request: true,
      requestedBy: {
        select: {
          id: true,
          role: true,
          memberships: { select: { workspaceId: true, role: true } },
        },
      },
    },
  });
  if (!row) return { skipped: "removed" };
  if (row.state === "ready") return { skipped: "already made" };
  /** The row disappears when the author cancels: that stops the work. */
  const update = async (data: { state?: PdfExportState; progress?: number }) => {
    const { count } = await client.pdfExport.updateMany({ where: { id: row.id }, data });
    if (count === 0) throw new Removed();
  };
  try {
    await update({ state: "working", progress: 1 });
    const request = pdfRequestSchema.parse(row.request);
    const membership = row.requestedBy.memberships.find((m) => m.workspaceId === row.workspaceId);
    const actor: Actor = {
      userId: row.requestedBy.id,
      role: row.requestedBy.role,
      sessionId: "job",
      workspace: membership ? { id: membership.workspaceId, role: membership.role } : null,
    };
    const { novel, acts, whole } = await planExport(client, actor, row.novelId, request);
    const { file } = await readPlannedProse(client, acts);
    const made = await manuscriptToPdf({
      meta: {
        title: novel.title,
        subtitle: novel.subtitle,
        author: novel.penName || novel.authorName,
        language: novel.language,
      },
      whole,
      acts: file,
      options: exportLayout(request),
      layout: request.layout,
      paper: request.paper,
      onProgress: (percent) => update({ progress: Math.max(1, Math.floor(percent)) }),
    });
    const { count } = await client.pdfExport.updateMany({
      where: { id: row.id },
      data: {
        state: "ready",
        progress: 100,
        pages: made.pages,
        bytes: made.data.length,
        missing: made.missing.slice(0, 200).join(""),
        data: new Uint8Array(made.data),
      },
    });
    return count === 0 ? { skipped: "removed" } : { pages: made.pages, bytes: made.data.length };
  } catch (error) {
    if (error instanceof Removed) return { skipped: "removed" };
    await client.pdfExport.updateMany({
      where: { id: row.id },
      data: { state: last ? "failed" : "waiting", progress: 0 },
    });
    throw error;
  }
}
