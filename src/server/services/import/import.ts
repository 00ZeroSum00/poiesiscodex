import "server-only";
import { createHash } from "node:crypto";
import { generateNKeysBetween } from "fractional-indexing";
import type { Prisma } from "@/generated/prisma/client.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { orphanAsset } from "@/server/services/assets/lifecycle.ts";
import { readSource, writeSource } from "@/server/services/assets/storage.ts";
import { queueSourceIndex } from "@/server/services/codex/mention-index.ts";
import { ImportFileError, readDocx } from "@/server/services/import/docx.ts";
import { conflict } from "@/server/services/library/common.ts";
import {
  lockStructure,
  novelScope,
  type ServiceContext,
} from "@/server/services/structure/common.ts";
import { checkDoc, SCHEMA_VERSION } from "@/shared/editor/schema.ts";
import type { ImportDocument, ImportFormat } from "@/shared/import/blocks.ts";
import { applyMapping, sceneDoc, suggestMapping } from "@/shared/import/mapping.ts";
import { MarkupError } from "@/shared/import/markup.ts";
import { decodeText, readHtml, readMarkdown, readText } from "@/shared/import/readers.ts";
import { ReportBuilder } from "@/shared/import/blocks.ts";
import {
  IMPORT_MAX_BYTES,
  type ImportCommit,
  type ImportCounts,
  type ImportPreviewDto,
  type ImportRecordDto,
  type ImportResultDto,
} from "@/shared/schemas/import.ts";
import { docSearchText } from "@/shared/text/search.ts";
import { docWordCount } from "@/shared/text/word-count.ts";

// Imports (IO-005…007, ADR-107…109). Preview stores the original file and returns what the
// readers found; commit reads that same stored file again, applies the author's mapping and
// appends the result in one transaction. Nothing existing is replaced.

const ZIP_SIG = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const OLE_SIG = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const PDF_SIG = Buffer.from("%PDF-");
const RTF_SIG = Buffer.from("{\\rtf");

const MIME: Record<ImportFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html",
  markdown: "text/markdown",
  text: "text/plain",
};

const invalid = (message: string, reason = "unreadable_file") =>
  new ApiError("invalid_request", message, {
    details: { reason, issues: [{ path: "file", message }] },
  });

/** Display name only: no folders, no control characters, at most 255 characters. */
export function cleanFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  let cleaned = "";
  for (const ch of base) {
    const code = ch.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) cleaned += ch;
  }
  cleaned = cleaned.trim().slice(0, 255);
  return cleaned || "imported file";
}

/** Decides the format from the file's bytes first and its name second. */
export function detectFormat(bytes: Buffer, fileName: string): ImportFormat {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  if (bytes.subarray(0, 4).equals(ZIP_SIG)) {
    if (ext === "docx" || ext === "") return "docx";
    if (ext === "docm")
      throw invalid("Word files with macros (.docm) are not imported. Save it as .docx first.");
    throw invalid(
      "This is a ZIP file. To import a Word document, use a .docx file; project bundles are imported from the library.",
    );
  }
  if (bytes.subarray(0, 8).equals(OLE_SIG)) {
    throw invalid(
      "Older Word files (.doc) cannot be read. Open it in your word processor and save it as .docx.",
    );
  }
  if (bytes.subarray(0, 5).equals(PDF_SIG))
    throw invalid("PDF files cannot be imported. Export the text as .docx or .txt first.");
  if (bytes.subarray(0, 5).equals(RTF_SIG))
    throw invalid("RTF files cannot be imported. Save it as .docx first.");
  if (
    bytes.subarray(0, 4096).includes(0) &&
    !(bytes[0] === 0xff && bytes[1] === 0xfe) &&
    !(bytes[0] === 0xfe && bytes[1] === 0xff)
  ) {
    throw invalid("This file is not text or a Word document.");
  }
  if (ext === "docx") throw invalid("This .docx file is damaged or not a Word document.");
  if (ext === "html" || ext === "htm" || ext === "xhtml") return "html";
  if (ext === "md" || ext === "markdown" || ext === "mdown") return "markdown";
  if (ext === "txt" || ext === "text") return "text";
  const head = bytes.subarray(0, 2048).toString("utf8").trimStart().toLowerCase();
  if (
    head.startsWith("<!doctype html") ||
    head.startsWith("<html") ||
    /<(p|h[1-6]|body|div)[\s>]/.test(head)
  )
    return "html";
  if (/^#{1,6}\s/m.test(head)) return "markdown";
  return "text";
}

/** Reads a file into blocks and a report, or explains why it cannot be read. */
export function readImport(bytes: Buffer, format: ImportFormat): ImportDocument {
  try {
    if (format === "docx") return readDocx(bytes);
    const report = new ReportBuilder(format);
    const text = decodeText(bytes, report);
    const doc =
      format === "html"
        ? readHtml(text)
        : format === "markdown"
          ? readMarkdown(text)
          : readText(text);
    return {
      blocks: doc.blocks,
      report: { ...doc.report, notes: [...report.notes, ...doc.report.notes] },
    };
  } catch (error) {
    if (error instanceof ImportFileError || error instanceof MarkupError)
      throw invalid(error.message);
    throw error;
  }
}

export async function previewImport(
  client: Db,
  actor: Actor,
  novelId: string,
  file: { bytes: Buffer; name: string },
): Promise<ImportPreviewDto> {
  const novel = await novelScope(client, actor, novelId, "library.write");
  if (file.bytes.length === 0) throw invalid("The file is empty.");
  if (file.bytes.length > IMPORT_MAX_BYTES)
    throw invalid("Files up to 20 MB can be imported.", "too_large");
  const fileName = cleanFileName(file.name);
  const format = detectFormat(file.bytes, fileName);
  const doc = readImport(file.bytes, format);

  // The original is kept exactly as uploaded (ADR-109): staged now, ready when imported,
  // removed by the usual sweep if the import is never completed.
  const id = newId();
  const storageKey = newId();
  await writeSource(novel.workspaceId, storageKey, file.bytes);
  await client.asset.create({
    data: {
      id,
      workspaceId: novel.workspaceId,
      kind: "import_source",
      status: "staged",
      storageKey,
      originalName: fileName,
      mime: MIME[format],
      bytes: file.bytes.length,
      storedBytes: file.bytes.length,
      sha256: createHash("sha256").update(file.bytes).digest("hex"),
      width: 0,
      height: 0,
      createdById: actor.userId,
    },
  });
  return {
    importId: id,
    fileName,
    format,
    bytes: file.bytes.length,
    blocks: doc.blocks,
    report: doc.report,
    suggested: suggestMapping(doc.blocks),
  };
}

function recordDto(row: {
  id: string;
  fileName: string;
  format: ImportFormat;
  bytes: number;
  counts: Prisma.JsonValue;
  report: Prisma.JsonValue;
  createdAt: Date;
}): ImportRecordDto {
  return {
    id: row.id,
    fileName: row.fileName,
    format: row.format,
    bytes: row.bytes,
    counts: row.counts as unknown as ImportCounts,
    report: row.report as unknown as ImportRecordDto["report"],
    createdAt: row.createdAt.toISOString(),
  };
}

async function lastRank(tx: Tx, kind: "act" | "chapter", parentId: string): Promise<string | null> {
  const row =
    kind === "act"
      ? await tx.act.findFirst({
          where: { novelId: parentId },
          orderBy: { rank: "desc" },
          select: { rank: true },
        })
      : await tx.chapter.findFirst({
          where: { actId: parentId },
          orderBy: { rank: "desc" },
          select: { rank: true },
        });
  return row?.rank ?? null;
}

export async function commitImport(
  client: Db,
  actor: Actor,
  novelId: string,
  input: ImportCommit,
  context: ServiceContext = {},
): Promise<ImportResultDto> {
  const novel = await novelScope(client, actor, novelId, "library.write");
  const asset = await client.asset.findFirst({
    where: {
      id: input.importId,
      workspaceId: novel.workspaceId,
      kind: "import_source",
      createdById: actor.userId,
    },
  });
  if (!asset) throw notFound();
  if (asset.status !== "staged") {
    throw conflict(
      "This file has already been imported or has expired. Choose the file again.",
      "import_used",
    );
  }
  const bytes = await readSource(asset.workspaceId, asset.storageKey);
  if (!bytes)
    throw conflict(
      "The uploaded file is no longer available. Choose the file again.",
      "import_expired",
    );
  const format = detectFormat(bytes, asset.originalName);
  const doc = readImport(bytes, format);
  const mapped = applyMapping(doc.blocks, input.mapping);
  if (mapped.errors.length > 0) {
    throw new ApiError("invalid_request", mapped.errors[0] ?? "This cannot be imported.", {
      details: {
        reason: "import_invalid",
        issues: mapped.errors.map((message) => ({ path: "mapping", message })),
      },
    });
  }
  const language =
    (await client.novel.findUnique({ where: { id: novel.id }, select: { language: true } }))
      ?.language ?? "en";

  // Every scene document is checked against the editor schema before anything is written.
  const docs = mapped.acts.map((act) =>
    act.chapters.map((chapter) =>
      chapter.scenes.map((scene) => {
        const checked = checkDoc(sceneDoc(scene.blocks));
        if (!checked.ok)
          throw new ApiError(
            "invalid_request",
            "Part of this file could not be turned into scene text.",
            { details: { reason: "import_invalid" } },
          );
        return checked.doc;
      }),
    ),
  );

  const now = context.now ?? new Date();
  return client.$transaction(async (tx) => {
    await lockStructure(tx, novel.id);
    const fresh = await tx.asset.findUnique({ where: { id: asset.id }, select: { status: true } });
    if (fresh?.status !== "staged") {
      throw conflict("This file has already been imported.", "import_used");
    }
    const base = { workspaceId: novel.workspaceId, novelId: novel.id };
    const acts: Prisma.ActCreateManyInput[] = [];
    const chapters: Prisma.ChapterCreateManyInput[] = [];
    const scenes: Prisma.SceneCreateManyInput[] = [];
    const contents: Prisma.SceneContentCreateManyInput[] = [];
    const revisions: Prisma.SceneRevisionCreateManyInput[] = [];

    const addChapters = (
      actId: string,
      list: (typeof mapped.acts)[number]["chapters"],
      listDocs: (typeof docs)[number],
      afterRank: string | null,
    ) => {
      const chapterRanks = generateNKeysBetween(afterRank, null, list.length);
      list.forEach((chapter, c) => {
        const chapterId = newId();
        chapters.push({
          ...base,
          id: chapterId,
          actId,
          rank: chapterRanks[c] as string,
          title: chapter.title,
        });
        const sceneRanks = generateNKeysBetween(null, null, chapter.scenes.length);
        chapter.scenes.forEach((scene, s) => {
          const sceneId = newId();
          const sceneDocJson = listDocs[c]?.[s];
          if (!sceneDocJson) return;
          const wordCount = docWordCount(sceneDocJson, language);
          scenes.push({
            ...base,
            id: sceneId,
            chapterId,
            rank: sceneRanks[s] as string,
            title: scene.title,
            status: wordCount > 0 ? "drafted" : "planned",
          });
          const json = sceneDocJson as unknown as Prisma.InputJsonValue;
          contents.push({
            ...base,
            sceneId,
            doc: json,
            schemaVersion: SCHEMA_VERSION,
            version: 1,
            wordCount,
            searchText: docSearchText(sceneDocJson),
            createdAt: now,
            updatedAt: now,
          });
          revisions.push({
            ...base,
            id: newId(),
            sceneId,
            doc: json,
            schemaVersion: SCHEMA_VERSION,
            contentVersion: 1,
            wordCount,
            reason: "imported",
            label: "Imported",
            createdById: actor.userId,
            createdAt: now,
          });
        });
      });
    };

    if (mapped.hasActs || input.target.kind === "new_act") {
      const actRanks = generateNKeysBetween(
        await lastRank(tx, "act", novel.id),
        null,
        mapped.acts.length,
      );
      mapped.acts.forEach((act, a) => {
        const actId = newId();
        const title =
          mapped.hasActs || input.target.kind !== "new_act"
            ? act.title
            : input.target.title || asset.originalName.replace(/\.[^.]+$/, "").slice(0, 200);
        acts.push({ ...base, id: actId, rank: actRanks[a] as string, title });
        addChapters(actId, act.chapters, docs[a] ?? [], null);
      });
    } else {
      const act = await tx.act.findFirst({
        where: { id: input.target.actId, novelId: novel.id, archivedAt: null },
        select: { id: true },
      });
      if (!act)
        throw conflict(
          "That act is no longer available. Reload and choose another.",
          "stale_position",
        );
      // Without acts in the mapping there is one implied act: its chapters go after the act's last.
      addChapters(
        act.id,
        mapped.acts.flatMap((x) => x.chapters),
        docs.flat(),
        await lastRank(tx, "chapter", act.id),
      );
    }

    if (acts.length > 0) await tx.act.createMany({ data: acts });
    if (chapters.length > 0) await tx.chapter.createMany({ data: chapters });
    if (scenes.length > 0) await tx.scene.createMany({ data: scenes });
    if (contents.length > 0) await tx.sceneContent.createMany({ data: contents });
    if (revisions.length > 0) await tx.sceneRevision.createMany({ data: revisions });
    for (const content of contents) {
      await queueSourceIndex(
        tx,
        "scene",
        content.sceneId,
        novel.workspaceId,
        { novelId: novel.id, seriesId: null },
        1,
      );
    }

    await tx.asset.update({ where: { id: asset.id }, data: { status: "ready" } });
    const counts: ImportCounts = {
      acts: acts.length,
      chapters: chapters.length,
      scenes: scenes.length,
      words: contents.reduce((sum, c) => sum + (c.wordCount ?? 0), 0),
    };
    const record = await tx.importRecord.create({
      data: {
        id: newId(),
        workspaceId: novel.workspaceId,
        novelId: novel.id,
        assetId: asset.id,
        format,
        fileName: asset.originalName,
        sha256: asset.sha256,
        bytes: asset.bytes,
        counts: counts as unknown as Prisma.InputJsonValue,
        mapping: input.mapping,
        report: {
          unsupported: doc.report.unsupported.map(({ kind, count }) => ({ kind, count })),
          notes: doc.report.notes,
        },
        createdById: actor.userId,
        createdAt: now,
      },
    });
    await tx.novel.update({ where: { id: novel.id }, data: { updatedAt: now } });
    await recordAudit(tx, {
      actorId: actor.userId,
      action: "import.commit",
      objectType: "novel",
      objectId: novel.id,
      requestId: context.requestId,
      metadata: { importId: record.id, format, ...counts },
    });
    return {
      record: recordDto(record),
      firstSceneId: scenes[0]?.id ?? null,
    };
  });
}

export async function listImports(
  client: Db,
  actor: Actor,
  novelId: string,
): Promise<ImportRecordDto[]> {
  const novel = await novelScope(client, actor, novelId, "library.read");
  const rows = await client.importRecord.findMany({
    where: { novelId: novel.id },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return rows.map(recordDto);
}

/** The original file of an import, exactly as uploaded. */
export async function importOriginal(
  client: Db,
  actor: Actor,
  importId: string,
): Promise<{ bytes: Buffer; fileName: string; mime: string }> {
  const record = await client.importRecord.findUnique({
    where: { id: importId },
    include: { asset: true },
  });
  if (!record || record.workspaceId !== actor.workspace?.id) throw notFound();
  await novelScope(client, actor, record.novelId, "library.read");
  const bytes = await readSource(record.workspaceId, record.asset.storageKey);
  if (!bytes) throw notFound();
  return { bytes, fileName: record.fileName, mime: record.asset.mime };
}

/** Purge support: import records go with their novel; their files are released. */
export async function purgeImports(tx: Tx, novelId: string, now?: Date): Promise<void> {
  const records = await tx.importRecord.findMany({ where: { novelId }, select: { assetId: true } });
  await tx.importRecord.deleteMany({ where: { novelId } });
  for (const record of records) await orphanAsset(tx, record.assetId, now);
}
