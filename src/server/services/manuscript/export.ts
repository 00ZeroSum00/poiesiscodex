import "server-only";
import sharp from "sharp";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db } from "@/server/db/client.ts";
import { ApiError, notFound } from "@/server/http/errors.ts";
import type { Actor } from "@/server/permissions/index.ts";
import { getStructure } from "@/server/services/structure/structure.ts";
import { readVariant } from "@/server/services/assets/storage.ts";
import { manuscriptToDocx, type DocxAct } from "@/server/services/manuscript/docx.ts";
import { manuscriptToEpub } from "@/server/services/manuscript/epub.ts";
import { manuscriptToHtml } from "@/shared/editor/html.ts";
import { manuscriptToFile } from "@/shared/editor/markdown.ts";
import { readDoc } from "@/shared/editor/schema.ts";
import type { ExportQuery } from "@/shared/schemas/manuscript.ts";

// Markdown / plain-text export (MP§11 P4), Word export (IO-002, ADR-072), HTML and EPUB (IO-009,
// ADR-145). Active scenes in story order; act and
// chapter headings from the structure; beats and excluded sections left out unless asked.
// Exporting is audited (what was exported, never the text).

const UNREADABLE = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "[This scene could not be read. Open it in PoiesisCodex to recover it from its history.]",
        },
      ],
    },
  ],
};

const EXTENSION = {
  markdown: "md",
  text: "txt",
  docx: "docx",
  html: "html",
  epub: "epub",
} as const;
const TYPE = {
  markdown: "text/markdown; charset=utf-8",
  text: "text/plain; charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  html: "text/html; charset=utf-8",
  epub: "application/epub+zip",
} as const;

export function exportFileName(title: string, extension: string): string {
  const base =
    title
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 80) || "manuscript";
  return `${base}.${extension}`;
}

/** The cropped cover as JPEG, which every e-reader shows (it is stored as WebP). */
async function coverJpeg(
  cover: { workspaceId: string; storageKey: string; altText: string } | null,
): Promise<{ jpeg: Buffer; alt: string } | null> {
  if (!cover) return null;
  const stored = await readVariant(cover.workspaceId, cover.storageKey, "cover");
  if (!stored) return null; // A lost picture file must not stop the text from being exported.
  return {
    jpeg: await sharp(stored).flatten({ background: "#ffffff" }).jpeg({ quality: 90 }).toBuffer(),
    alt: cover.altText,
  };
}

export type ExportChoice = Pick<ExportQuery, "scope" | "id">;

/** What an export covers: the novel's details and its acts, chapters and scenes in story order. */
export async function planExport(client: Db, actor: Actor, novelId: string, query: ExportChoice) {
  const structure = await getStructure(client, actor, novelId);
  const novel = await client.novel.findUniqueOrThrow({
    where: { id: novelId },
    select: {
      title: true,
      subtitle: true,
      authorName: true,
      penName: true,
      language: true,
      description: true,
      seriesNumber: true,
      series: { select: { title: true, deletedAt: true } },
      cover: { select: { workspaceId: true, storageKey: true, altText: true } },
    },
  });

  let chapterNumber = 0;
  let acts = structure.acts.map((act, actIndex) => ({
    id: act.id,
    title: act.title || `Act ${String(actIndex + 1)}`,
    chapters: act.chapters.map((chapter) => {
      chapterNumber += 1;
      return {
        id: chapter.id,
        title: chapter.title || `Chapter ${String(chapterNumber)}`,
        subtitle: chapter.subtitle,
        scenes: chapter.scenes.map((scene) => ({
          id: scene.id,
          title: scene.title,
          summary: scene.summary,
        })),
      };
    }),
  }));

  if (query.scope !== "novel") {
    if (!query.id) throw notFound();
    const id = query.id;
    if (query.scope === "act") acts = acts.filter((act) => act.id === id);
    else if (query.scope === "chapter") {
      acts = acts
        .map((act) => ({ ...act, chapters: act.chapters.filter((chapter) => chapter.id === id) }))
        .filter((act) => act.chapters.length > 0);
    } else {
      acts = acts
        .map((act) => ({
          ...act,
          chapters: act.chapters
            .map((chapter) => ({
              ...chapter,
              scenes: chapter.scenes.filter((scene) => scene.id === id),
            }))
            .filter((chapter) => chapter.scenes.length > 0),
        }))
        .filter((act) => act.chapters.length > 0);
    }
    if (acts.length === 0) throw notFound();
  }

  return { novel, acts, whole: query.scope === "novel" };
}

export type ExportPlan = Awaited<ReturnType<typeof planExport>>;

/** The plan with every scene's prose. */
export async function readPlannedProse(client: Db, acts: ExportPlan["acts"]) {
  const sceneIds = acts.flatMap((act) =>
    act.chapters.flatMap((chapter) => chapter.scenes.map((scene) => scene.id)),
  );
  const rows = await client.sceneContent.findMany({ where: { sceneId: { in: sceneIds } } });
  const docs = new Map(
    rows.map((row) => {
      const read = readDoc(row.doc, row.schemaVersion);
      return [row.sceneId, read.ok ? read.doc : UNREADABLE];
    }),
  );
  const file: DocxAct[] = acts.map((act) => ({
    title: act.title,
    chapters: act.chapters.map((chapter) => ({
      title: chapter.title,
      subtitle: chapter.subtitle,
      scenes: chapter.scenes.map((scene) => ({
        title: scene.title,
        summary: scene.summary,
        doc: docs.get(scene.id) ?? { type: "doc", content: [] },
      })),
    })),
  }));
  return { file, scenes: sceneIds.length };
}

export function exportLayout(query: {
  beats: boolean;
  excluded: boolean;
  acts: boolean;
  subtitles: boolean;
  summaries: boolean;
}) {
  return {
    includeBeats: query.beats,
    includeExcludedSections: query.excluded,
    actTitles: query.acts,
    chapterSubtitles: query.subtitles,
    sceneSummaries: query.summaries,
  };
}

export async function exportManuscript(
  client: Db,
  actor: Actor,
  novelId: string,
  query: ExportQuery,
  requestId?: string,
): Promise<{ fileName: string; contentType: string; body: string | Buffer }> {
  if (query.format === "pdf")
    throw new ApiError("invalid_request", "A PDF is made in the background: use Export in Write.");
  const format = query.format;
  const { novel, acts, whole } = await planExport(client, actor, novelId, query);
  const { file, scenes } = await readPlannedProse(client, acts);
  const layout = exportLayout(query);
  const meta = {
    title: whole ? novel.title : "",
    subtitle: whole ? novel.subtitle : "",
    author: novel.penName || novel.authorName,
    language: novel.language,
  };
  const epub = async () => {
    const part = acts[0]?.chapters[0];
    return manuscriptToEpub({
      meta: {
        // A part is a file of its own, not a new copy of the book.
        id: whole ? novelId : (query.id ?? novelId),
        title: whole
          ? novel.title
          : [novel.title, query.scope === "act" ? acts[0]?.title : part?.title]
              .filter(Boolean)
              .join(": "),
        subtitle: novel.subtitle,
        author: meta.author,
        description: whole ? novel.description : "",
        language: novel.language,
        series:
          whole && novel.series && !novel.series.deletedAt && novel.seriesNumber !== null
            ? { title: novel.series.title, number: String(Number(novel.seriesNumber)) }
            : null,
        modified: new Date(),
      },
      whole,
      cover: whole ? await coverJpeg(novel.cover) : null,
      acts: file,
      options: layout,
    });
  };
  const body =
    format === "epub"
      ? await epub()
      : format === "html"
        ? manuscriptToHtml(meta, file, layout)
        : format === "docx"
          ? manuscriptToDocx(meta, file, layout)
          : manuscriptToFile(whole ? novel.title : "", file, format, {
              includeBeats: query.beats,
              includeExcludedSections: query.excluded,
            });
  await recordAudit(client, {
    actorId: actor.userId,
    action: "manuscript.export",
    objectType: "novel",
    objectId: novelId,
    requestId,
    metadata: {
      scope: query.scope,
      format,
      scenes,
      beats: query.beats,
      excluded: query.excluded,
      ...(format !== "markdown" && format !== "text"
        ? { acts: query.acts, subtitles: query.subtitles, summaries: query.summaries }
        : {}),
    },
  });
  return {
    fileName: exportFileName(novel.title, EXTENSION[format]),
    contentType: TYPE[format],
    body,
  };
}
