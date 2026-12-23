import "server-only";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Prisma } from "@/generated/prisma/client.ts";
import { readZip, ZipError } from "@/server/archive/zip.ts";
import { recordAudit } from "@/server/audit/audit.ts";
import type { Db, Tx } from "@/server/db/client.ts";
import { ApiError } from "@/server/http/errors.ts";
import { newId } from "@/server/ids.ts";
import { enqueueJob } from "@/server/jobs/queue.ts";
import { assertCan, type Actor } from "@/server/permissions/index.ts";
import {
  processImportedOriginal,
  storedBytesOf,
  type ProcessedCover,
} from "@/server/services/assets/images.ts";
import { assertRoom } from "@/server/services/assets/library.ts";
import {
  processLibraryImage,
  type ProcessedLibraryImage,
} from "@/server/services/assets/library-images.ts";
import { removeAssetFiles, writeSource, writeVariants } from "@/server/services/assets/storage.ts";
import { RESEARCH_MIME, detectResearchFormat } from "@/server/services/research/library.ts";
import {
  ADDED_IN,
  BUNDLE_FORMAT,
  BUNDLE_FORMAT_VERSION,
  BUNDLE_LIMITS,
  ROW_SCHEMAS,
  TABLES,
  assetFile,
  dataFile,
  entrySnapshotSchema,
  manifestSchema,
  type Manifest,
  type Rows,
  type Table,
} from "@/server/services/bundle/format.ts";
import { entrySearchText, validateFieldValue } from "@/server/services/codex/entries.ts";
import { familyDirectional } from "@/shared/schemas/codex.ts";
import { snippetSearchText } from "@/server/services/codex/snippets.ts";
import { lockLibrary, workspaceOf } from "@/server/services/library/common.ts";
import { topNovelRank } from "@/server/services/library/novels.ts";
import { topSeriesRank } from "@/server/services/library/series.ts";
import { MAX_FEATURES, MAX_LAYERS, pointsProblem } from "@/shared/atlas/geometry.ts";
import {
  GREGORIAN,
  calendarProblems,
  dateProblem,
  dateSpan,
  rangeProblem,
  type Calendar,
} from "@/shared/chronology/calendar.ts";
import { normalizeTerm } from "@/shared/codex/mentions.ts";
import { FamilyIndex, familyProblems } from "@/shared/genealogy/family.ts";
import { checkNote, readDoc, SCHEMA_VERSION } from "@/shared/editor/schema.ts";
import type { ImportResultDto, ImportSummaryDto } from "@/shared/schemas/bundle.ts";
import { readExportDefaults } from "@/shared/schemas/export.ts";
import { RESEARCH_MAX_BYTES } from "@/shared/schemas/research.ts";
import { docSearchText } from "@/shared/text/search.ts";
import { docWordCount } from "@/shared/text/word-count.ts";

// Project bundle import (IO-004, ADR-070). Two calls with the same file: `checkBundle`
// reads and validates everything and reports what would be created; `importBundle` does
// the same checks again and then writes a new project in one transaction, with every ID
// replaced. Nothing in the file is trusted: the archive, the manifest, every row, every
// reference, every document and every picture are checked before anything is written.

function invalid(message: string): never {
  throw new ApiError("invalid_request", message, { details: { reason: "invalid_bundle" } });
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function knownMigrations(): Promise<string[]> {
  try {
    const dir = path.join(/*turbopackIgnore: true*/ process.cwd(), "prisma", "migrations");
    const entries = await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

// ----- Reading and validating ---------------------------------------------------------------

interface Parsed {
  manifest: Manifest;
  rows: Rows;
  files: Map<string, Buffer>;
  warnings: string[];
  /** Field values, progressions and revisions are checked again against the database. */
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

async function parse(buffer: Buffer): Promise<Parsed> {
  let files: Map<string, Buffer>;
  try {
    files = readZip(buffer, BUNDLE_LIMITS);
  } catch (error) {
    if (error instanceof ZipError) {
      invalid(`This file is not a PoiesisCodex project bundle (${error.message})`);
    }
    throw error;
  }
  const manifestFile = files.get("manifest.json");
  if (!manifestFile) invalid("This file is not a PoiesisCodex project bundle (no manifest).");
  let manifestJson: unknown;
  try {
    manifestJson = JSON.parse(manifestFile.toString("utf8"));
  } catch {
    invalid("The bundle's manifest is damaged.");
  }
  if ((manifestJson as { format?: unknown } | null)?.format !== BUNDLE_FORMAT) {
    invalid("This file is not a PoiesisCodex project bundle.");
  }
  const version = (manifestJson as { formatVersion?: unknown }).formatVersion;
  if (typeof version === "number" && version > BUNDLE_FORMAT_VERSION) {
    invalid("This bundle was made by a newer version of PoiesisCodex. Update the app first.");
  }
  const manifestParsed = manifestSchema.safeParse(manifestJson);
  if (!manifestParsed.success) invalid("The bundle's manifest is damaged.");
  const manifest = manifestParsed.data;
  const known = await knownMigrations();
  const newest = [...known].sort().at(-1) ?? "";
  if (manifest.schema && !known.includes(manifest.schema) && manifest.schema > newest) {
    invalid("This bundle was made by a newer version of PoiesisCodex. Update the app first.");
  }

  // Every file is listed with its checksum, and nothing unlisted is present.
  for (const name of files.keys()) {
    if (name === "manifest.json") continue;
    const expected = manifest.files[name];
    if (!expected) invalid(`The bundle holds an unexpected file (${name}).`);
    if (sha256(files.get(name) as Buffer) !== expected) {
      invalid(`The bundle is damaged: ${name} does not match its checksum.`);
    }
  }
  for (const name of Object.keys(manifest.files)) {
    if (!files.has(name)) invalid(`The bundle is incomplete: ${name} is missing.`);
  }

  const rows = {} as Record<Table, unknown[]>;
  for (const table of TABLES) {
    const file = files.get(dataFile(table));
    const since = ADDED_IN[table];
    if (!file && since !== undefined && manifest.formatVersion < since) {
      rows[table] = []; // An older bundle: this kind of material did not exist yet.
      continue;
    }
    if (!file) invalid(`The bundle is incomplete: ${dataFile(table)} is missing.`);
    let list: unknown;
    try {
      list = JSON.parse(file.toString("utf8"));
    } catch {
      invalid(`The bundle is damaged: ${dataFile(table)} is not valid JSON.`);
    }
    if (!Array.isArray(list)) invalid(`The bundle is damaged: ${dataFile(table)} is not a list.`);
    const schema = ROW_SCHEMAS[table];
    rows[table] = list.map((row, index) => {
      const parsed = schema.safeParse(row);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        const where = issue?.path.map(String).join(".") ?? "";
        invalid(
          `The bundle holds a record this version cannot accept (${dataFile(table)}, item ${String(index + 1)}${where ? `, ${where}` : ""}).`,
        );
      }
      return parsed.data;
    });
  }
  return { manifest, rows: rows as Rows, files, warnings: [] };
}

/** Throws for broken references; drops (with a warning) links the app would refuse. */
function checkReferences(parsed: Parsed): void {
  const { manifest, rows, files, warnings } = parsed;
  const kind = manifest.kind;

  const allIds = new Set<string>();
  for (const table of TABLES) {
    for (const row of rows[table]) {
      const id = (row as { id?: string }).id;
      if (id === undefined) continue;
      if (allIds.has(id)) invalid("The bundle is damaged: an ID is used twice.");
      allIds.add(id);
    }
  }
  const index = <T extends { id: string }>(list: T[]) => new Map(list.map((row) => [row.id, row]));
  const unique = (keys: string[], what: string) => {
    if (new Set(keys).size !== keys.length) invalid(`The bundle is damaged: duplicate ${what}.`);
  };

  if (kind === "novel") {
    if (rows.series.length !== 0 || rows.novels.length !== 1) {
      invalid("The bundle is damaged: a novel bundle holds exactly one novel.");
    }
  } else {
    if (rows.series.length !== 1)
      invalid("The bundle is damaged: a series bundle holds one series.");
    const seriesId = rows.series[0]?.id;
    for (const novel of rows.novels) {
      if (novel.seriesId !== seriesId || !novel.seriesRank) {
        invalid("The bundle is damaged: a book does not belong to its series.");
      }
    }
    unique(
      rows.novels.map((novel) => novel.seriesRank ?? ""),
      "book positions",
    );
    unique(
      rows.novels.flatMap((novel) =>
        novel.seriesNumber === null ? [] : [String(Math.round(novel.seriesNumber * 100))],
      ),
      "book numbers",
    );
  }
  const novels = index(rows.novels);
  const acts = index(rows.acts);
  const chapters = index(rows.chapters);
  const scenes = index(rows.scenes);
  const labels = index(rows.sceneLabels);
  const assets = index(rows.assets);
  const seriesId = rows.series[0]?.id ?? null;

  for (const act of rows.acts) {
    if (!novels.has(act.novelId)) invalid("The bundle is damaged: an act has no novel.");
  }
  unique(
    rows.acts.map((act) => `${act.novelId}:${act.rank}`),
    "act positions",
  );
  for (const chapter of rows.chapters) {
    if (acts.get(chapter.actId)?.novelId !== chapter.novelId) {
      invalid("The bundle is damaged: a chapter has no act.");
    }
  }
  unique(
    rows.chapters.map((chapter) => `${chapter.actId}:${chapter.rank}`),
    "chapter positions",
  );
  for (const scene of rows.scenes) {
    if (chapters.get(scene.chapterId)?.novelId !== scene.novelId) {
      invalid("The bundle is damaged: a scene has no chapter.");
    }
  }
  unique(
    rows.scenes.map((scene) => `${scene.chapterId}:${scene.rank}`),
    "scene positions",
  );
  for (const label of rows.sceneLabels) {
    if (!novels.has(label.novelId)) invalid("The bundle is damaged: a label has no novel.");
  }
  unique(
    rows.sceneLabels.map((label) => `${label.novelId}:${label.rank}`),
    "label positions",
  );
  for (const link of rows.sceneLabelLinks) {
    const scene = scenes.get(link.sceneId);
    if (!scene || labels.get(link.labelId)?.novelId !== scene.novelId) {
      invalid("The bundle is damaged: a scene label points nowhere.");
    }
  }
  unique(
    rows.sceneLabelLinks.map((link) => `${link.sceneId}:${link.labelId}`),
    "scene labels",
  );
  for (const content of rows.sceneContents) {
    if (!scenes.has(content.sceneId)) invalid("The bundle is damaged: prose has no scene.");
  }
  unique(
    rows.sceneContents.map((content) => content.sceneId),
    "scene prose",
  );
  for (const revision of rows.sceneRevisions) {
    if (!scenes.has(revision.sceneId)) invalid("The bundle is damaged: a revision has no scene.");
  }

  // Owners of entries, fields and snippets: a novel in the bundle, or the series.
  const checkOwner = (row: { novelId: string | null; seriesId: string | null }, what: string) => {
    if ((row.novelId === null) === (row.seriesId === null)) {
      invalid(`The bundle is damaged: ${what} belongs to nothing.`);
    }
    if (row.novelId !== null && !novels.has(row.novelId)) {
      invalid(`The bundle is damaged: ${what} belongs to a novel that is not in it.`);
    }
    if (kind === "series" && row.seriesId !== null && row.seriesId !== seriesId) {
      invalid(`The bundle is damaged: ${what} belongs to another series.`);
    }
  };
  for (const entry of rows.codexEntries) checkOwner(entry, "a Codex entry");
  for (const field of rows.codexFields) checkOwner(field, "a custom field");
  for (const snippet of rows.snippets) checkOwner(snippet, "a musing");
  const entries = index(rows.codexEntries);
  const fields = index(rows.codexFields);
  const snippets = index(rows.snippets);
  const tags = index(rows.codexTags);

  /** Whether an entry (or field) can be seen from a novel, after the import's scope change. */
  const visible = (owner: { novelId: string | null; seriesId: string | null }, novelId: string) =>
    kind === "novel" || owner.seriesId !== null || owner.novelId === novelId;

  for (const asset of rows.assets) {
    if (!files.has(assetFile(asset.id))) invalid("The bundle is incomplete: a picture is missing.");
  }
  const pictureOf = (id: string | null, kind: "cover" | "codex_thumbnail") => {
    if (id === null) return;
    if (assets.get(id)?.kind !== kind) invalid("The bundle is damaged: a picture points nowhere.");
  };
  for (const row of rows.series) pictureOf(row.coverAssetId, "cover");
  for (const row of rows.novels) pictureOf(row.coverAssetId, "cover");
  for (const row of rows.codexEntries) pictureOf(row.thumbnailAssetId, "codex_thumbnail");

  // Library images and research documents (ADR-126): each has its own file, belongs to the
  // project or to the whole library, and is listed only with entries and scenes in it.
  const fileUsers = new Map<string, number>();
  const fileOf = (assetId: string, kind: "library_image" | "research_source", what: string) => {
    if (assets.get(assetId)?.kind !== kind) invalid(`The bundle is damaged: ${what} has no file.`);
    fileUsers.set(assetId, (fileUsers.get(assetId) ?? 0) + 1);
  };
  const libraryOwner = (row: { novelId: string | null; seriesId: string | null }, what: string) => {
    if (row.novelId === null && row.seriesId === null) return; // the whole library
    checkOwner(row, what);
  };
  for (const row of rows.libraryAssets) {
    libraryOwner(row, "an image");
    fileOf(row.assetId, "library_image", "an image");
  }
  for (const row of rows.researchDocuments) {
    libraryOwner(row, "a research document");
    fileOf(row.assetId, "research_source", "a research document");
  }
  for (const asset of rows.assets) {
    const shared = asset.kind === "library_image" || asset.kind === "research_source";
    if (shared && fileUsers.get(asset.id) !== 1)
      invalid("The bundle is damaged: a file belongs to nothing, or to two things.");
  }
  const checkLinks = (
    links: { entryId: string | null; sceneId: string | null }[],
    owners: Set<string>,
    ownerOfLink: (link: never) => string,
    what: string,
  ) => {
    const seen = new Set<string>();
    for (const link of links) {
      if ((link.entryId === null) === (link.sceneId === null))
        invalid(`The bundle is damaged: ${what} is listed with nothing.`);
      if (!owners.has(ownerOfLink(link as never)))
        invalid(`The bundle is damaged: ${what} link points nowhere.`);
      if (link.entryId !== null && !entries.has(link.entryId))
        invalid(`The bundle is damaged: ${what} is listed with an entry that is not in it.`);
      if (link.sceneId !== null && !scenes.has(link.sceneId))
        invalid(`The bundle is damaged: ${what} is listed with a scene that is not in it.`);
      const key = `${ownerOfLink(link as never)}:${link.entryId ?? ""}:${link.sceneId ?? ""}`;
      if (seen.has(key)) invalid(`The bundle is damaged: duplicate ${what} links.`);
      seen.add(key);
    }
  };
  checkLinks(
    rows.assetLinks,
    new Set(rows.libraryAssets.map((row) => row.id)),
    (link: { libraryAssetId: string }) => link.libraryAssetId,
    "an image",
  );
  checkLinks(
    rows.researchLinks,
    new Set(rows.researchDocuments.map((row) => row.id)),
    (link: { documentId: string }) => link.documentId,
    "a research document",
  );

  let dropped = 0;
  for (const scene of rows.scenes) {
    if (scene.povEntryId === null) continue;
    const entry = entries.get(scene.povEntryId);
    if (!entry) invalid("The bundle is damaged: a point of view points nowhere.");
    if (!visible(entry, scene.novelId) || entry.type !== "character") {
      scene.povEntryId = null;
      dropped++;
    }
  }
  for (const alias of rows.codexAliases) {
    if (!entries.has(alias.entryId)) invalid("The bundle is damaged: an alias has no entry.");
  }
  for (const link of rows.codexEntryTags) {
    if (!entries.has(link.entryId) || !tags.has(link.tagId)) {
      invalid("The bundle is damaged: a tag points nowhere.");
    }
  }
  unique(
    rows.codexEntryTags.map((link) => `${link.entryId}:${link.tagId}`),
    "tags",
  );
  for (const value of rows.codexFieldValues) {
    if (!entries.has(value.entryId) || !fields.has(value.fieldId)) {
      invalid("The bundle is damaged: a field value points nowhere.");
    }
  }
  unique(
    rows.codexFieldValues.map((value) => `${value.entryId}:${value.fieldId}`),
    "field values",
  );
  const linkable = (
    source: { novelId: string | null; seriesId: string | null },
    target: typeof source,
  ) =>
    kind === "novel" ||
    (source.seriesId !== null
      ? target.seriesId !== null
      : target.seriesId !== null || target.novelId === source.novelId);
  rows.codexRelations = rows.codexRelations.filter((relation) => {
    const source = entries.get(relation.sourceId);
    const target = entries.get(relation.targetId);
    if (!source || !target) invalid("The bundle is damaged: a relation points nowhere.");
    // A family link (ADR-130, ADR-138) points from the elder to the younger, so it may join a
    // series entry to a book's entry either way round; its direction follows its role.
    const family = relation.family !== "none";
    if (family && relation.directional !== familyDirectional(relation.family))
      invalid("The bundle is damaged: a family link points the wrong way.");
    if (!family && (relation.sourceWord !== "neutral" || relation.targetWord !== "neutral"))
      invalid("The bundle is damaged: a relation that is not family has family words.");
    if (
      relation.sourceId === relation.targetId ||
      !(linkable(source, target) || (family && linkable(target, source)))
    ) {
      dropped++;
      return false;
    }
    return true;
  });
  unique(
    rows.codexRelations.map((r) => `${r.sourceId}:${r.targetId}:${r.kind}`),
    "relations",
  );
  unique(
    rows.codexRelations
      .filter((r) => r.family !== "none")
      .map((r) => [r.sourceId, r.targetId].sort().join(":")),
    "family links",
  );
  checkWorld(parsed, entries, scenes, novels);
  rows.sceneReferences = rows.sceneReferences.filter((reference) => {
    const scene = scenes.get(reference.sceneId);
    const entry = entries.get(reference.entryId);
    if (!scene || !entry) invalid("The bundle is damaged: a scene reference points nowhere.");
    if (!visible(entry, scene.novelId)) {
      dropped++;
      return false;
    }
    return true;
  });
  unique(
    rows.sceneReferences.map((r) => `${r.sceneId}:${r.entryId}`),
    "scene references",
  );
  rows.codexProgressions = rows.codexProgressions.filter((progression) => {
    const entry = entries.get(progression.entryId);
    const scene = scenes.get(progression.anchorSceneId);
    if (!entry || !scene) invalid("The bundle is damaged: a story change points nowhere.");
    if ((progression.operation === "field") !== (progression.fieldId !== null)) {
      invalid("The bundle is damaged: a story change is incomplete.");
    }
    if (progression.fieldId !== null && !fields.has(progression.fieldId)) {
      invalid("The bundle is damaged: a story change points at a missing field.");
    }
    if (!visible(entry, scene.novelId)) {
      dropped++;
      return false;
    }
    return true;
  });
  unique(
    rows.codexProgressions.map((p) => `${p.entryId}:${String(p.sequence)}`),
    "story change order",
  );
  for (const revision of rows.codexEntryRevisions) {
    if (!entries.has(revision.entryId)) invalid("The bundle is damaged: a revision has no entry.");
  }
  for (const revision of rows.snippetRevisions) {
    if (!snippets.has(revision.snippetId)) {
      invalid("The bundle is damaged: a revision has no musing.");
    }
  }
  if (dropped > 0) {
    warnings.push(
      `${plural(dropped, "Codex link")} between books that cannot see each other will be left out.`,
    );
  }
  if (manifest.omitted.progressions > 0) {
    warnings.push(
      `${plural(manifest.omitted.progressions, "story change")} anchored in other books of the series were not in the bundle.`,
    );
  }
}

type Owned = { novelId: string | null; seriesId: string | null };

/**
 * The Phase 14 world (format 3, ADR-128/129/130): calendars that hold together, events with
 * valid dates on a calendar their owner can see, layers, markers and regions of maps in the
 * bundle with valid points, and links to entries and scenes in it. Links the app would refuse
 * between books that cannot see each other are left out with a warning; impossible family
 * links are kept, with a warning, and listed in World → Family trees.
 */
function checkWorld(
  parsed: Parsed,
  entries: Map<string, Rows["codexEntries"][number]>,
  scenes: Map<string, Rows["scenes"][number]>,
  novels: Map<string, Rows["novels"][number]>,
): void {
  const { manifest, rows, warnings } = parsed;
  const kind = manifest.kind;
  const seriesId = rows.series[0]?.id ?? null;
  const checkOwner = (row: Owned, what: string) => {
    if ((row.novelId === null) === (row.seriesId === null))
      invalid(`The bundle is damaged: ${what} belongs to nothing.`);
    if (row.novelId !== null && !novels.has(row.novelId))
      invalid(`The bundle is damaged: ${what} belongs to a novel that is not in it.`);
    if (kind === "series" && row.seriesId !== null && row.seriesId !== seriesId)
      invalid(`The bundle is damaged: ${what} belongs to another series.`);
  };
  const unique = (keys: string[], what: string) => {
    if (new Set(keys).size !== keys.length) invalid(`The bundle is damaged: duplicate ${what}.`);
  };
  let dropped = 0;

  // Calendars.
  const calendars = new Map<string, Calendar & Owned>();
  for (const row of rows.storyCalendars) {
    checkOwner(row, "a calendar");
    if (calendarProblems(row).length > 0)
      invalid("The bundle is damaged: a calendar does not hold together.");
    const ids = row.months.flatMap((month) => (month.id ? [month.id] : []));
    if (new Set(ids).size !== ids.length)
      invalid("The bundle is damaged: a month is listed twice.");
    calendars.set(row.id, { ...row, gregorian: false });
  }

  // Events: a calendar their owner can see (after the import's scope change), and valid dates.
  const events = new Map<string, Rows["storyEvents"][number]>();
  for (const row of rows.storyEvents) {
    checkOwner(row, "an event");
    if (row.calendarId !== null) {
      const calendar = calendars.get(row.calendarId);
      if (!calendar) invalid("The bundle is damaged: an event's calendar is not in it.");
      const visible =
        kind === "novel" ||
        calendar.seriesId !== null ||
        (row.novelId !== null && calendar.novelId === row.novelId);
      if (!visible) invalid("The bundle is damaged: an event uses a calendar it cannot see.");
    }
    const calendar = row.calendarId ? calendars.get(row.calendarId) : undefined;
    const problem = calendar ? eventProblem(calendar, row) : eventProblem(null, row);
    if (problem) invalid(`The bundle is damaged: an event's date is not valid (${problem})`);
    events.set(row.id, row);
  }

  /** Whether an item owned by `owner` may be linked to the entry or scene, after import. */
  const canSee = (
    owner: Owned | null,
    link: { entryId: string | null; sceneId: string | null },
  ) => {
    if (kind === "novel" || owner === null || owner.seriesId !== null) return true;
    if (link.sceneId !== null) return scenes.get(link.sceneId)?.novelId === owner.novelId;
    const entry = entries.get(link.entryId ?? "");
    return entry?.seriesId !== null || entry.novelId === owner.novelId;
  };
  const checkLinks = <T extends { entryId: string | null; sceneId: string | null }>(
    links: T[],
    ownerOf: (link: T) => Owned | null | undefined,
    keyOf: (link: T) => string,
    what: string,
  ): T[] => {
    const kept = links.filter((link) => {
      const owner = ownerOf(link);
      if (owner === undefined) invalid(`The bundle is damaged: ${what} link points nowhere.`);
      if ((link.entryId === null) === (link.sceneId === null))
        invalid(`The bundle is damaged: ${what} is linked to nothing.`);
      if (link.entryId !== null && !entries.has(link.entryId))
        invalid(`The bundle is damaged: ${what} is linked to an entry that is not in it.`);
      if (link.sceneId !== null && !scenes.has(link.sceneId))
        invalid(`The bundle is damaged: ${what} is linked to a scene that is not in it.`);
      if (!canSee(owner, link)) {
        dropped++;
        return false;
      }
      return true;
    });
    unique(
      kept.map((link) => `${keyOf(link)}:${link.entryId ?? ""}:${link.sceneId ?? ""}`),
      `${what} links`,
    );
    return kept;
  };
  rows.storyEventLinks = checkLinks(
    rows.storyEventLinks,
    (link) => events.get(link.eventId),
    (link) => link.eventId,
    "an event",
  );

  // Maps: layers and features of a map in the bundle, points on the picture.
  const maps = new Map(rows.libraryAssets.filter((row) => row.isMap).map((row) => [row.id, row]));
  const layers = new Map<string, Rows["mapLayers"][number]>();
  const perMap = new Map<string, { layers: number; features: number }>();
  const tally = (mapId: string, part: "layers" | "features") => {
    const count = perMap.get(mapId) ?? { layers: 0, features: 0 };
    count[part]++;
    perMap.set(mapId, count);
    if (count.layers > MAX_LAYERS || count.features > MAX_FEATURES)
      invalid("The bundle is damaged: a map holds more than this version accepts.");
  };
  for (const row of rows.mapLayers) {
    if (!maps.has(row.libraryAssetId)) invalid("The bundle is damaged: a map layer has no map.");
    tally(row.libraryAssetId, "layers");
    layers.set(row.id, row);
  }
  const features = new Map<string, Rows["mapFeatures"][number]>();
  for (const row of rows.mapFeatures) {
    if (!maps.has(row.libraryAssetId))
      invalid("The bundle is damaged: a marker or region has no map.");
    if (row.layerId !== null && layers.get(row.layerId)?.libraryAssetId !== row.libraryAssetId)
      invalid("The bundle is damaged: a marker or region is on another map's layer.");
    if (pointsProblem(row.kind, row.points))
      invalid("The bundle is damaged: a marker or region is not on its map.");
    tally(row.libraryAssetId, "features");
    features.set(row.id, row);
  }
  rows.mapFeatureLinks = checkLinks(
    rows.mapFeatureLinks,
    (link) => {
      const feature = features.get(link.featureId);
      if (!feature) return undefined;
      const map = maps.get(feature.libraryAssetId);
      return map && map.novelId === null && map.seriesId === null ? null : map;
    },
    (link) => link.featureId,
    "a marker or region",
  );

  // Graph places: one per entry and book, for an entry that book can see. How a picture was
  // arranged is not worth a warning, so a place that doesn't fit is simply left out.
  const placed = new Set<string>();
  const novelIds = new Set(rows.novels.map((row) => row.id));
  const ownerNovel = new Map(rows.codexEntries.map((row) => [row.id, row.novelId]));
  rows.graphPlaces = rows.graphPlaces.filter((row) => {
    const owner = ownerNovel.get(row.entryId);
    const key = `${row.novelId}:${row.entryId}`;
    if (owner === undefined || !novelIds.has(row.novelId) || placed.has(key)) return false;
    placed.add(key);
    return owner === null || owner === row.novelId;
  });

  if (dropped > 0)
    warnings.push(
      `${plural(dropped, "event or map link")} between books that cannot see each other will be left out.`,
    );

  // Family links that make someone their own biological ancestor are kept, and listed.
  const family = new FamilyIndex({
    people: rows.codexEntries.map((entry) => ({
      id: entry.id,
      name: entry.name,
      type: entry.type,
      color: null,
      scope: entry.novelId ? "novel" : "series",
      born: null,
      died: null,
    })),
    links: rows.codexRelations.flatMap((r) =>
      r.family === "none" ? [] : [{ ...r, family: r.family }],
    ),
  });
  const cycles = familyProblems(family).filter((p) => p.kind === "biological_cycle").length;
  if (cycles > 0)
    warnings.push(
      `${plural(cycles, "family loop")} would make someone their own biological ancestor. They come across as they are; World → Family trees lists them.`,
    );
}

/** Why an event's dates do not fit its calendar (Gregorian when null), or null. */
function eventProblem(
  calendar: Calendar | null,
  row: Pick<Rows["storyEvents"][number], "start" | "end">,
): string | null {
  const cal = calendar ?? GREGORIAN;
  const problem = dateProblem(cal, row.start) ?? (row.end ? dateProblem(cal, row.end) : null);
  if (problem) return problem;
  return row.end ? rangeProblem(cal, row.start, row.end) : null;
}

/** Documents must be ones the editor can open; notes are required to be valid. */
function checkDocuments(parsed: Parsed): void {
  const { rows, warnings } = parsed;
  const note = (doc: unknown, what: string) => {
    const checked = checkNote(doc);
    if (!checked.ok) invalid(`The bundle holds ${what} this version cannot read.`);
    return checked.doc;
  };
  for (const entry of rows.codexEntries) {
    entry.description = note(entry.description, `a Codex description ("${entry.name}")`);
    entry.research = note(entry.research, `Codex research notes ("${entry.name}")`);
  }
  for (const snippet of rows.snippets) {
    if (snippet.schemaVersion !== SCHEMA_VERSION) {
      invalid(`The bundle holds a musing this version cannot read ("${snippet.title}").`);
    }
    snippet.doc = note(snippet.doc, `a musing ("${snippet.title}")`);
  }
  for (const progression of rows.codexProgressions) {
    if (progression.operation !== "field") {
      progression.value = note(progression.value, "a story change");
    }
  }
  const isObject = (value: unknown) =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  let unreadable = 0;
  for (const content of rows.sceneContents) {
    const read = readDoc(content.doc, content.schemaVersion);
    if (read.ok) {
      content.doc = read.doc;
      content.schemaVersion = SCHEMA_VERSION;
      continue;
    }
    if (!isObject(content.doc) || content.schemaVersion > SCHEMA_VERSION) {
      invalid("The bundle holds scene prose this version cannot read.");
    }
    unreadable++;
  }
  if (unreadable > 0) {
    warnings.push(
      `${plural(unreadable, "scene")} could not be read and will open in recovery, as in the original.`,
    );
  }
  let badHistory = 0;
  rows.sceneRevisions = rows.sceneRevisions.filter((revision) => {
    if (readDoc(revision.doc, revision.schemaVersion).ok) return true;
    if (isObject(revision.doc) && revision.schemaVersion <= SCHEMA_VERSION) return true;
    badHistory++;
    return false;
  });
  rows.snippetRevisions = rows.snippetRevisions.filter((revision) => {
    const checked = checkNote(revision.doc);
    if (!checked.ok || revision.schemaVersion !== SCHEMA_VERSION) {
      badHistory++;
      return false;
    }
    revision.doc = checked.doc;
    return true;
  });
  rows.codexEntryRevisions = rows.codexEntryRevisions.filter((revision) => {
    const snapshot = entrySnapshotSchema.safeParse(revision.snapshot);
    if (
      !snapshot.success ||
      !checkNote(snapshot.data.description).ok ||
      !checkNote(snapshot.data.research).ok
    ) {
      badHistory++;
      return false;
    }
    return true;
  });
  if (badHistory > 0) {
    warnings.push(
      `${plural(badHistory, "earlier version")} could not be read and will be left out.`,
    );
  }
}

interface PreparedFiles {
  pictures: Map<string, ProcessedCover>;
  images: Map<string, ProcessedLibraryImage>;
  /** Research files as they are, checked like an upload (ADR-123). */
  sources: Map<string, Buffer>;
}

/** Reads library images and research files like uploads; drops (with a warning) any that fail. */
async function prepareLibraryFiles(
  parsed: Parsed,
): Promise<Pick<PreparedFiles, "images" | "sources">> {
  const { rows, files, warnings } = parsed;
  const images = new Map<string, ProcessedLibraryImage>();
  const sources = new Map<string, Buffer>();
  const assets = new Map(rows.assets.map((asset) => [asset.id, asset]));
  let badImages = 0;
  for (const row of rows.libraryAssets) {
    try {
      images.set(
        row.assetId,
        await processLibraryImage(files.get(assetFile(row.assetId)) as Buffer),
      );
    } catch {
      badImages++;
    }
  }
  let badDocuments = 0;
  for (const row of rows.researchDocuments) {
    const bytes = files.get(assetFile(row.assetId)) as Buffer;
    const name = assets.get(row.assetId)?.originalName ?? "";
    try {
      if (bytes.length === 0 || bytes.length > RESEARCH_MAX_BYTES) throw new Error("size");
      if (detectResearchFormat(bytes, name) !== row.format) throw new Error("format");
      sources.set(row.assetId, bytes);
    } catch {
      badDocuments++;
    }
  }
  if (badImages > 0)
    warnings.push(`${plural(badImages, "image")} could not be read and will be left out.`);
  if (badDocuments > 0)
    warnings.push(
      `${plural(badDocuments, "research document")} could not be read and will be left out.`,
    );
  if (badImages + badDocuments > 0) {
    rows.libraryAssets = rows.libraryAssets.filter((row) => images.has(row.assetId));
    rows.researchDocuments = rows.researchDocuments.filter((row) => sources.has(row.assetId));
    const keptImages = new Set(rows.libraryAssets.map((row) => row.id));
    const keptDocuments = new Set(rows.researchDocuments.map((row) => row.id));
    rows.assetLinks = rows.assetLinks.filter((link) => keptImages.has(link.libraryAssetId));
    rows.researchLinks = rows.researchLinks.filter((link) => keptDocuments.has(link.documentId));
    // A map left out takes its layers, markers and regions with it.
    rows.mapLayers = rows.mapLayers.filter((row) => keptImages.has(row.libraryAssetId));
    rows.mapFeatures = rows.mapFeatures.filter((row) => keptImages.has(row.libraryAssetId));
    const keptFeatures = new Set(rows.mapFeatures.map((row) => row.id));
    rows.mapFeatureLinks = rows.mapFeatureLinks.filter((link) => keptFeatures.has(link.featureId));
    rows.assets = rows.assets.filter(
      (asset) =>
        (asset.kind !== "library_image" || images.has(asset.id)) &&
        (asset.kind !== "research_source" || sources.has(asset.id)),
    );
  }
  return { images, sources };
}

async function preparePictures(parsed: Parsed): Promise<Map<string, ProcessedCover>> {
  const { rows, files, warnings } = parsed;
  const ready = new Map<string, ProcessedCover>();
  let failed = 0;
  for (const asset of rows.assets) {
    if (asset.kind === "library_image" || asset.kind === "research_source") continue;
    try {
      ready.set(
        asset.id,
        await processImportedOriginal(
          files.get(assetFile(asset.id)) as Buffer,
          asset.kind === "cover" ? "cover" : "square",
          asset.crop,
        ),
      );
    } catch {
      failed++;
    }
  }
  if (failed > 0) {
    warnings.push(`${plural(failed, "picture")} could not be read and will be left out.`);
    const clear = (id: string | null) => (id && ready.has(id) ? id : null);
    for (const row of rows.series) row.coverAssetId = clear(row.coverAssetId);
    for (const row of rows.novels) row.coverAssetId = clear(row.coverAssetId);
    for (const row of rows.codexEntries) row.thumbnailAssetId = clear(row.thumbnailAssetId);
    rows.assets = rows.assets.filter(
      (asset) =>
        asset.kind === "library_image" || asset.kind === "research_source" || ready.has(asset.id),
    );
  }
  return ready;
}

async function load(buffer: Buffer) {
  const parsed = await parse(buffer);
  checkReferences(parsed);
  checkDocuments(parsed);
  const pictures = await preparePictures(parsed);
  const { images, sources } = await prepareLibraryFiles(parsed);
  return { parsed, prepared: { pictures, images, sources } satisfies PreparedFiles };
}

function summary(parsed: Parsed): ImportSummaryDto {
  const { manifest, rows, warnings } = parsed;
  return {
    kind: manifest.kind,
    title: manifest.title,
    createdAt: manifest.createdAt,
    appVersion: manifest.appVersion,
    counts: {
      novels: rows.novels.length,
      acts: rows.acts.length,
      chapters: rows.chapters.length,
      scenes: rows.scenes.length,
      words: rows.sceneContents.reduce((total, content) => total + content.wordCount, 0),
      entries: rows.codexEntries.length,
      snippets: rows.snippets.length,
      pictures: rows.assets.length - rows.libraryAssets.length - rows.researchDocuments.length,
      images: rows.libraryAssets.length,
      research: rows.researchDocuments.length,
      events: rows.storyEvents.length,
      mapFeatures: rows.mapFeatures.length,
      familyLinks: rows.codexRelations.filter((r) => r.family !== "none").length,
      revisions:
        rows.sceneRevisions.length + rows.codexEntryRevisions.length + rows.snippetRevisions.length,
    },
    warnings: [...warnings],
  };
}

/** Validates a bundle and reports what an import would create. Writes nothing. */
export async function checkBundle(
  _client: Db,
  actor: Actor,
  buffer: Buffer,
): Promise<ImportSummaryDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.write", { type: "workspace", id: workspaceId });
  const { parsed } = await load(buffer);
  return summary(parsed);
}

// ----- Writing ---------------------------------------------------------------------------------

/** Replaces every bundle ID inside a JSON value (strings and object keys). */
function remapJson(value: unknown, map: Map<string, string>): unknown {
  if (typeof value === "string") return UUID.test(value) ? (map.get(value) ?? value) : value;
  if (Array.isArray(value)) return value.map((item) => remapJson(item, map));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        UUID.test(key) ? (map.get(key) ?? key) : key,
        remapJson(item, map),
      ]),
    );
  }
  return value;
}

const json = (value: unknown) => value as Prisma.InputJsonValue;
const at = (value: string) => new Date(value);
const atOrNull = (value: string | null) => (value ? new Date(value) : null);

/** Imports a bundle as a new project in the actor's workspace. */
export async function importBundle(
  client: Db,
  actor: Actor,
  buffer: Buffer,
  requestId?: string,
): Promise<ImportResultDto> {
  const workspaceId = workspaceOf(actor);
  assertCan(actor, "library.write", { type: "workspace", id: workspaceId });
  const { parsed, prepared } = await load(buffer);
  const { pictures, images, sources } = prepared;
  const { rows, manifest } = parsed;
  const kind = manifest.kind;

  const map = new Map<string, string>();
  for (const table of TABLES) {
    for (const row of rows[table]) {
      const id = (row as { id?: string }).id;
      if (id !== undefined) map.set(id, newId());
    }
  }
  const id = (old: string) => map.get(old) as string;
  const optional = (old: string | null) => (old === null ? null : (map.get(old) ?? null));
  const onlyNovel = rows.novels[0]?.id ?? "";
  const seriesId = rows.series[0] ? id(rows.series[0].id) : null;
  const ownerOf = (row: { novelId: string | null; seriesId: string | null }) =>
    kind === "novel"
      ? { novelId: id(onlyNovel), seriesId: null }
      : row.seriesId !== null
        ? { novelId: null, seriesId }
        : { novelId: id(row.novelId as string), seriesId: null };
  const languageOf = new Map(rows.novels.map((novel) => [novel.id, novel.language]));
  const sceneNovel = new Map(rows.scenes.map((scene) => [scene.id, scene.novelId]));

  // Pictures go to disk first (new storage keys); the transaction then points at them.
  const storageKeys = new Map<string, string>();
  try {
    for (const asset of rows.assets) {
      const storageKey = newId();
      storageKeys.set(asset.id, storageKey);
      const image = images.get(asset.id);
      const source = sources.get(asset.id);
      if (image) {
        await writeVariants(workspaceId, storageKey, {
          original: image.original,
          preview: image.preview,
          thumb: image.thumb,
        });
      } else if (source) {
        await writeSource(workspaceId, storageKey, source);
      } else {
        const processed = pictures.get(asset.id) as ProcessedCover;
        await writeVariants(workspaceId, storageKey, {
          original: processed.original,
          cover: processed.cover,
          thumb: processed.thumb,
        });
      }
    }
    const result = await client.$transaction(
      (tx) =>
        write(tx, {
          actor,
          workspaceId,
          rows,
          kind,
          pictures,
          images,
          sources,
          storageKeys,
          id,
          optional,
          ownerOf,
          seriesId,
          languageOf,
          sceneNovel,
          map,
          warnings: parsed.warnings,
          requestId,
        }),
      { timeout: 300_000, maxWait: 30_000 },
    );
    return { ...summary(parsed), ...result };
  } catch (error) {
    for (const storageKey of storageKeys.values()) {
      await removeAssetFiles(workspaceId, storageKey).catch(() => undefined);
    }
    if (error instanceof ApiError) throw error;
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && /^P20(0[0-9]|1[0-9])$/.test(code)) {
      invalid("The bundle holds data this version of PoiesisCodex does not accept.");
    }
    throw error;
  }
}

interface WriteContext {
  actor: Actor;
  workspaceId: string;
  rows: Rows;
  kind: "novel" | "series";
  pictures: Map<string, ProcessedCover>;
  images: Map<string, ProcessedLibraryImage>;
  sources: Map<string, Buffer>;
  storageKeys: Map<string, string>;
  id: (old: string) => string;
  optional: (old: string | null) => string | null;
  ownerOf: (row: { novelId: string | null; seriesId: string | null }) => {
    novelId: string | null;
    seriesId: string | null;
  };
  seriesId: string | null;
  languageOf: Map<string, string>;
  sceneNovel: Map<string, string>;
  map: Map<string, string>;
  warnings: string[];
  requestId: string | undefined;
}

async function write(
  tx: Tx,
  context: WriteContext,
): Promise<{ seriesId: string | null; novelIds: string[] }> {
  const { actor, workspaceId, rows, id, optional, ownerOf, map } = context;
  const userId = actor.userId;
  await lockLibrary(tx, workspaceId);

  // Room under the workspace's storage limit (ADR-124), checked under the lock: library images
  // and research files can be refused; covers and Codex pictures count but never are.
  const adding = rows.assets.reduce((total, asset) => {
    const image = context.images.get(asset.id);
    const source = context.sources.get(asset.id);
    if (image) return total + storedBytesOf(image);
    if (source) return total + source.length;
    return total;
  }, 0);
  if (adding > 0) await assertRoom(tx, workspaceId, adding);

  for (const asset of rows.assets) {
    const image = context.images.get(asset.id);
    const source = context.sources.get(asset.id);
    if (image) {
      await tx.asset.create({
        data: {
          id: id(asset.id),
          workspaceId,
          kind: "library_image",
          status: "ready",
          storageKey: context.storageKeys.get(asset.id) as string,
          originalName: asset.originalName,
          mime: "image/webp",
          bytes: image.bytes,
          storedBytes: storedBytesOf(image),
          sha256: image.uploadSha256,
          width: image.width,
          height: image.height,
          altText: asset.altText,
          variants: image.variants,
          createdById: userId,
        },
      });
      continue;
    }
    if (source) {
      const format = context.rows.researchDocuments.find((row) => row.assetId === asset.id)?.format;
      await tx.asset.create({
        data: {
          id: id(asset.id),
          workspaceId,
          kind: "research_source",
          status: "ready",
          storageKey: context.storageKeys.get(asset.id) as string,
          originalName: asset.originalName,
          mime: format ? RESEARCH_MIME[format] : "application/octet-stream",
          bytes: source.length,
          storedBytes: source.length,
          sha256: sha256(source),
          width: 0,
          height: 0,
          createdById: userId,
        },
      });
      continue;
    }
    const processed = context.pictures.get(asset.id) as ProcessedCover;
    await tx.asset.create({
      data: {
        id: id(asset.id),
        workspaceId,
        kind: asset.kind,
        status: "ready",
        storageKey: context.storageKeys.get(asset.id) as string,
        originalName: asset.originalName,
        mime: "image/webp",
        bytes: processed.bytes,
        sha256: processed.sha256,
        width: processed.width,
        height: processed.height,
        altText: asset.altText,
        crop: processed.crop,
        variants: processed.variants,
        storedBytes: storedBytesOf(processed),
        createdById: userId,
      },
    });
  }
  for (const series of rows.series) {
    await tx.series.create({
      data: {
        id: id(series.id),
        workspaceId,
        title: series.title.trim(),
        description: series.description,
        coverAssetId: optional(series.coverAssetId),
        libraryRank: await topSeriesRank(tx, workspaceId),
        archivedAt: atOrNull(series.archivedAt),
        createdAt: at(series.createdAt),
        updatedAt: at(series.updatedAt),
      },
    });
  }
  // The last book first, so the series reads in order at the top of the library.
  for (const novel of [...rows.novels].reverse()) {
    await tx.novel.create({
      data: {
        id: id(novel.id),
        workspaceId,
        seriesId: context.kind === "series" ? context.seriesId : null,
        seriesRank: context.kind === "series" ? novel.seriesRank : null,
        seriesNumber: context.kind === "series" ? novel.seriesNumber : null,
        title: novel.title.trim(),
        subtitle: novel.subtitle,
        authorName: novel.authorName,
        penName: novel.penName,
        description: novel.description,
        coverAssetId: optional(novel.coverAssetId),
        status: novel.status,
        defaultPov: novel.defaultPov,
        defaultTense: novel.defaultTense,
        language: novel.language,
        exportDefaults: json(readExportDefaults(novel.exportDefaults)),
        chatMentions: novel.chatMentions,
        libraryRank: await topNovelRank(tx, workspaceId),
        archivedAt: atOrNull(novel.archivedAt),
        createdAt: at(novel.createdAt),
        updatedAt: at(novel.updatedAt),
      },
    });
  }
  await tx.sceneLabel.createMany({
    data: rows.sceneLabels.map((label) => ({
      id: id(label.id),
      workspaceId,
      novelId: id(label.novelId),
      name: label.name.trim(),
      color: label.color,
      rank: label.rank,
      createdAt: at(label.createdAt),
      updatedAt: at(label.updatedAt),
    })),
  });

  // Tags are workspace-wide: reuse one with the same name, otherwise create it.
  const existingTags = await tx.codexTag.findMany({
    where: { workspaceId },
    select: { id: true, name: true },
  });
  const byName = new Map(existingTags.map((tag) => [tag.name.toLowerCase(), tag.id]));
  for (const tag of rows.codexTags) {
    const found = byName.get(tag.name.trim().toLowerCase());
    if (found) {
      map.set(tag.id, found);
      continue;
    }
    await tx.codexTag.create({
      data: { id: id(tag.id), workspaceId, name: tag.name.trim(), color: tag.color },
    });
    byName.set(tag.name.trim().toLowerCase(), id(tag.id));
  }

  const aliasesOf = new Map<string, string[]>();
  for (const alias of rows.codexAliases) {
    if (alias.isExclusion) continue;
    aliasesOf.set(alias.entryId, [...(aliasesOf.get(alias.entryId) ?? []), alias.value]);
  }
  await tx.codexEntry.createMany({
    data: rows.codexEntries.map((entry) => ({
      id: id(entry.id),
      workspaceId,
      ...ownerOf(entry),
      type: entry.type,
      category: entry.category.trim(),
      name: entry.name.trim(),
      description: json(remapJson(entry.description, map)),
      research: json(remapJson(entry.research, map)),
      links: json(entry.links),
      color: entry.color,
      thumbnailAssetId: optional(entry.thumbnailAssetId),
      aiVisibility: entry.aiVisibility,
      trackingEnabled: entry.trackingEnabled,
      caseSensitive: entry.caseSensitive,
      pluralize: entry.pluralize,
      trackIn: entry.trackIn,
      wordCount: docWordCount(entry.description),
      searchText: entrySearchText(
        entry.name,
        entry.category,
        aliasesOf.get(entry.id) ?? [],
        entry.description,
      ),
      archivedAt: atOrNull(entry.archivedAt),
      createdAt: at(entry.createdAt),
      updatedAt: at(entry.updatedAt),
    })),
  });
  const seenAliases = new Set<string>();
  const aliases = rows.codexAliases.flatMap((alias) => {
    const normalized = normalizeTerm(alias.value);
    const key = `${alias.entryId}:${normalized}:${String(alias.isExclusion)}`;
    if (!normalized || normalized.length > 240 || seenAliases.has(key)) return [];
    seenAliases.add(key);
    return [
      {
        id: id(alias.id),
        workspaceId,
        entryId: id(alias.entryId),
        value: alias.value.trim(),
        normalized,
        isExclusion: alias.isExclusion,
        createdAt: at(alias.createdAt),
      },
    ];
  });
  await tx.codexAlias.createMany({ data: aliases });
  await tx.codexEntryTag.createMany({
    data: rows.codexEntryTags.map((link) => ({
      entryId: id(link.entryId),
      tagId: id(link.tagId),
      workspaceId,
    })),
    skipDuplicates: true,
  });
  await tx.codexFieldDefinition.createMany({
    data: rows.codexFields.map((field) => ({
      id: id(field.id),
      workspaceId,
      ...ownerOf(field),
      label: field.label.trim(),
      kind: field.kind,
      options: json(field.options),
      appliesTo: field.appliesTo,
      aiVisible: field.aiVisible,
      rank: field.rank,
      archivedAt: atOrNull(field.archivedAt),
      createdAt: at(field.createdAt),
      updatedAt: at(field.updatedAt),
    })),
  });

  await tx.act.createMany({
    data: rows.acts.map((act) => ({
      id: id(act.id),
      workspaceId,
      novelId: id(act.novelId),
      rank: act.rank,
      title: act.title,
      summary: act.summary,
      archivedAt: atOrNull(act.archivedAt),
      createdAt: at(act.createdAt),
      updatedAt: at(act.updatedAt),
    })),
  });
  await tx.chapter.createMany({
    data: rows.chapters.map((chapter) => ({
      id: id(chapter.id),
      workspaceId,
      novelId: id(chapter.novelId),
      actId: id(chapter.actId),
      rank: chapter.rank,
      title: chapter.title,
      subtitle: chapter.subtitle,
      summary: chapter.summary,
      archivedAt: atOrNull(chapter.archivedAt),
      createdAt: at(chapter.createdAt),
      updatedAt: at(chapter.updatedAt),
    })),
  });
  await tx.scene.createMany({
    data: rows.scenes.map((scene) => ({
      id: id(scene.id),
      workspaceId,
      novelId: id(scene.novelId),
      chapterId: id(scene.chapterId),
      rank: scene.rank,
      title: scene.title,
      subtitle: scene.subtitle,
      summary: scene.summary,
      status: scene.status,
      povCharacter: scene.povCharacter,
      povEntryId: optional(scene.povEntryId),
      aiExcluded: scene.aiExcluded,
      archivedAt: atOrNull(scene.archivedAt),
      createdAt: at(scene.createdAt),
      updatedAt: at(scene.updatedAt),
    })),
  });
  await tx.sceneLabelLink.createMany({
    data: rows.sceneLabelLinks.map((link) => ({
      sceneId: id(link.sceneId),
      labelId: id(link.labelId),
      novelId: id(context.sceneNovel.get(link.sceneId) as string),
      createdAt: at(link.createdAt),
    })),
  });
  await tx.sceneContent.createMany({
    data: rows.sceneContents.map((content) => {
      const novelId = context.sceneNovel.get(content.sceneId) as string;
      const read = readDoc(content.doc, content.schemaVersion);
      return {
        sceneId: id(content.sceneId),
        workspaceId,
        novelId: id(novelId),
        doc: json(content.doc),
        schemaVersion: content.schemaVersion,
        wordCount: read.ok
          ? docWordCount(read.doc, context.languageOf.get(novelId) ?? "en")
          : content.wordCount,
        searchText: read.ok ? docSearchText(read.doc) : "",
        createdAt: at(content.createdAt),
        updatedAt: at(content.updatedAt),
      };
    }),
  });
  await tx.sceneRevision.createMany({
    data: rows.sceneRevisions.map((revision) => ({
      id: id(revision.id),
      workspaceId,
      novelId: id(context.sceneNovel.get(revision.sceneId) as string),
      sceneId: id(revision.sceneId),
      doc: json(revision.doc),
      schemaVersion: revision.schemaVersion,
      contentVersion: revision.contentVersion,
      wordCount: revision.wordCount,
      reason: revision.reason,
      label: revision.label,
      createdById: userId,
      createdAt: at(revision.createdAt),
    })),
  });

  // Field values and field story changes are checked by the same rules as the editor.
  let droppedValues = 0;
  const fieldsById = new Map(rows.codexFields.map((field) => [field.id, field]));
  const entriesById = new Map(rows.codexEntries.map((entry) => [entry.id, entry]));
  const usable = (
    field: (typeof rows.codexFields)[number],
    entry: (typeof rows.codexEntries)[number],
  ) => {
    const fieldOwner = ownerOf(field);
    const entryOwner = ownerOf(entry);
    const ownerFits =
      fieldOwner.seriesId !== null
        ? true
        : entryOwner.novelId !== null && fieldOwner.novelId === entryOwner.novelId;
    return ownerFits && (field.appliesTo.length === 0 || field.appliesTo.includes(entry.type));
  };
  for (const value of rows.codexFieldValues) {
    const field = fieldsById.get(value.fieldId);
    const entry = entriesById.get(value.entryId);
    if (!field || !entry || !usable(field, entry)) {
      droppedValues++;
      continue;
    }
    try {
      const stored = await validateFieldValue(
        tx,
        field,
        remapJson(value.value, map),
        { id: id(entry.id), workspaceId, ...ownerOf(entry) },
        "value",
      );
      await tx.codexFieldValue.create({
        data: {
          entryId: id(entry.id),
          fieldId: id(field.id),
          workspaceId,
          value: stored,
          updatedAt: at(value.updatedAt),
        },
      });
    } catch {
      droppedValues++;
    }
  }
  await tx.codexRelation.createMany({
    data: rows.codexRelations.map((relation) => ({
      id: id(relation.id),
      workspaceId,
      sourceId: id(relation.sourceId),
      targetId: id(relation.targetId),
      kind: relation.kind,
      directional: relation.directional,
      family: relation.family,
      sourceWord: relation.sourceWord,
      targetWord: relation.targetWord,
      notes: relation.notes,
      createdAt: at(relation.createdAt),
      updatedAt: at(relation.updatedAt),
    })),
  });
  await tx.sceneReference.createMany({
    data: rows.sceneReferences.map((reference) => ({
      sceneId: id(reference.sceneId),
      entryId: id(reference.entryId),
      novelId: id(context.sceneNovel.get(reference.sceneId) as string),
      workspaceId,
      provenance: reference.provenance,
      createdById: userId,
      createdAt: at(reference.createdAt),
    })),
  });
  for (const progression of rows.codexProgressions) {
    const entry = entriesById.get(progression.entryId);
    let value: unknown = remapJson(progression.value, map);
    if (progression.fieldId !== null) {
      const field = fieldsById.get(progression.fieldId);
      if (!field || !entry || !usable(field, entry)) {
        droppedValues++;
        continue;
      }
      try {
        value = await validateFieldValue(
          tx,
          field,
          value,
          { id: id(entry.id), workspaceId, ...ownerOf(entry) },
          "value",
        );
      } catch {
        droppedValues++;
        continue;
      }
    }
    await tx.codexProgression.create({
      data: {
        id: id(progression.id),
        workspaceId,
        entryId: id(progression.entryId),
        anchorSceneId: id(progression.anchorSceneId),
        anchorNovelId: id(context.sceneNovel.get(progression.anchorSceneId) as string),
        operation: progression.operation,
        fieldId: optional(progression.fieldId),
        value: json(value),
        note: progression.note,
        sequence: progression.sequence,
        aiVisible: progression.aiVisible,
        archivedAt: atOrNull(progression.archivedAt),
        createdAt: at(progression.createdAt),
        updatedAt: at(progression.updatedAt),
      },
    });
  }
  if (droppedValues > 0) {
    context.warnings.push(
      `${plural(droppedValues, "custom field value")} that no longer fit their field were left out.`,
    );
  }
  await tx.codexEntryRevision.createMany({
    data: rows.codexEntryRevisions.map((revision) => ({
      id: id(revision.id),
      workspaceId,
      entryId: id(revision.entryId),
      snapshot: json(remapJson(revision.snapshot, map)),
      entryVersion: revision.entryVersion,
      reason: revision.reason,
      label: revision.label,
      createdById: userId,
      createdAt: at(revision.createdAt),
    })),
  });
  await tx.snippet.createMany({
    data: rows.snippets.map((snippet) => ({
      id: id(snippet.id),
      workspaceId,
      ...ownerOf(snippet),
      title: snippet.title.trim(),
      doc: json(snippet.doc),
      schemaVersion: snippet.schemaVersion,
      wordCount: docWordCount(snippet.doc),
      category: snippet.category.trim(),
      starred: snippet.starred,
      pinned: snippet.pinned,
      aiVisibility: snippet.aiVisibility,
      searchText: snippetSearchText(snippet.title, snippet.category, snippet.doc),
      archivedAt: atOrNull(snippet.archivedAt),
      createdAt: at(snippet.createdAt),
      updatedAt: at(snippet.updatedAt),
    })),
  });
  await tx.snippetRevision.createMany({
    data: rows.snippetRevisions.map((revision) => ({
      id: id(revision.id),
      workspaceId,
      snippetId: id(revision.snippetId),
      title: revision.title,
      doc: json(revision.doc),
      schemaVersion: revision.schemaVersion,
      bodyVersion: revision.bodyVersion,
      wordCount: revision.wordCount,
      reason: revision.reason,
      label: revision.label,
      createdById: userId,
      createdAt: at(revision.createdAt),
    })),
  });

  // Library images, research documents and where they are listed (ADR-126). Material of the
  // whole library comes in as the new project's own.
  const projectOwner = (row: { novelId: string | null; seriesId: string | null }) =>
    row.novelId === null && row.seriesId === null
      ? context.kind === "series"
        ? { novelId: null, seriesId: context.seriesId }
        : { novelId: id(rows.novels[0]?.id ?? ""), seriesId: null }
      : ownerOf(row);
  const linkTarget = (link: { entryId: string | null; sceneId: string | null }) =>
    link.sceneId !== null
      ? {
          entryId: null,
          sceneId: id(link.sceneId),
          novelId: id(context.sceneNovel.get(link.sceneId) as string),
        }
      : { entryId: optional(link.entryId), sceneId: null, novelId: null };
  for (const row of rows.libraryAssets) {
    await tx.libraryAsset.create({
      data: {
        id: id(row.id),
        workspaceId,
        ...projectOwner(row),
        assetId: id(row.assetId),
        title: row.title.trim(),
        caption: row.caption,
        altText: row.altText,
        folder: row.folder,
        tags: [...new Set(row.tags)],
        isMap: row.isMap,
        createdById: userId,
        archivedAt: atOrNull(row.archivedAt),
        createdAt: at(row.createdAt),
      },
    });
  }
  if (rows.assetLinks.length > 0) {
    await tx.assetLink.createMany({
      data: rows.assetLinks.map((link) => ({
        id: id(link.id),
        workspaceId,
        libraryAssetId: id(link.libraryAssetId),
        ...linkTarget(link),
        createdAt: at(link.createdAt),
      })),
    });
  }
  for (const row of rows.researchDocuments) {
    const documentId = id(row.id);
    await tx.researchDocument.create({
      data: {
        id: documentId,
        workspaceId,
        ...projectOwner(row),
        assetId: id(row.assetId),
        title: row.title.trim(),
        author: row.author,
        publisher: row.publisher,
        year: row.year,
        url: row.url,
        notes: row.notes,
        format: row.format,
        aiUse: row.aiUse,
        createdById: userId,
        archivedAt: atOrNull(row.archivedAt),
        createdAt: at(row.createdAt),
      },
    });
    // The text is read again from the file, by the job worker, as for an upload.
    await enqueueJob(tx, {
      type: "research.extract",
      workspaceId,
      scope: { documentId },
      idempotencyKey: `research.extract:${documentId}:1`,
      maxAttempts: 2,
    });
  }
  if (rows.researchLinks.length > 0) {
    await tx.researchLink.createMany({
      data: rows.researchLinks.map((link) => ({
        id: id(link.id),
        workspaceId,
        documentId: id(link.documentId),
        ...linkTarget(link),
        createdAt: at(link.createdAt),
      })),
    });
  }

  // The Phase 14 world (format 3). Calendars keep their month ids (new ones for months that
  // had none); events get their place in time again from their dates.
  const calendarDefs = new Map<string, Calendar>();
  for (const row of rows.storyCalendars) {
    const months = row.months.map((month) => ({
      id: month.id ?? newId(),
      name: month.name.trim(),
      days: month.days,
    }));
    calendarDefs.set(row.id, {
      id: row.id,
      name: row.name,
      gregorian: false,
      months,
      eras: row.eras,
    });
    await tx.storyCalendar.create({
      data: {
        id: id(row.id),
        workspaceId,
        ...ownerOf(row),
        name: row.name.trim(),
        months: json(months),
        eras: json(row.eras),
        archivedAt: atOrNull(row.archivedAt),
        createdAt: at(row.createdAt),
      },
    });
  }
  for (const row of rows.storyEvents) {
    const calendar = row.calendarId ? calendarDefs.get(row.calendarId) : undefined;
    const cal = calendar ?? GREGORIAN;
    await tx.storyEvent.create({
      data: {
        id: id(row.id),
        workspaceId,
        ...ownerOf(row),
        calendarId: optional(row.calendarId),
        title: row.title.trim(),
        notes: row.notes,
        kind: row.kind,
        startYear: row.start.year,
        startMonth: row.start.month,
        startDay: row.start.day,
        endYear: row.end?.year ?? null,
        endMonth: row.end?.month ?? null,
        endDay: row.end?.day ?? null,
        certainty: row.certainty,
        color: row.color,
        sortFirst: BigInt(dateSpan(cal, row.start).first),
        sortLast: BigInt(dateSpan(cal, row.end ?? row.start).last),
        archivedAt: atOrNull(row.archivedAt),
        createdAt: at(row.createdAt),
      },
    });
  }
  if (rows.storyEventLinks.length > 0) {
    await tx.storyEventLink.createMany({
      data: rows.storyEventLinks.map((link) => ({
        id: id(link.id),
        workspaceId,
        eventId: id(link.eventId),
        ...linkTarget(link),
        createdAt: at(link.createdAt),
      })),
    });
  }
  // Layers are numbered 0, 1, 2… per map in their order.
  const layerGroups = new Map<string, Rows["mapLayers"]>();
  for (const row of rows.mapLayers) {
    const group = layerGroups.get(row.libraryAssetId) ?? [];
    group.push(row);
    layerGroups.set(row.libraryAssetId, group);
  }
  for (const group of layerGroups.values()) {
    group.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    for (const [position, row] of group.entries()) {
      await tx.mapLayer.create({
        data: {
          id: id(row.id),
          workspaceId,
          libraryAssetId: id(row.libraryAssetId),
          name: row.name.trim(),
          position,
          shownByDefault: row.shownByDefault,
          createdAt: at(row.createdAt),
        },
      });
    }
  }
  if (rows.mapFeatures.length > 0) {
    await tx.mapFeature.createMany({
      data: rows.mapFeatures.map((row) => ({
        id: id(row.id),
        workspaceId,
        libraryAssetId: id(row.libraryAssetId),
        layerId: optional(row.layerId),
        kind: row.kind,
        label: row.label.trim(),
        notes: row.notes,
        color: row.color,
        xs: row.points.map((point) => point.x),
        ys: row.points.map((point) => point.y),
        createdById: userId,
        createdAt: at(row.createdAt),
      })),
    });
  }
  if (rows.mapFeatureLinks.length > 0) {
    await tx.mapFeatureLink.createMany({
      data: rows.mapFeatureLinks.map((link) => ({
        id: id(link.id),
        workspaceId,
        featureId: id(link.featureId),
        ...linkTarget(link),
        createdAt: at(link.createdAt),
      })),
    });
  }

  if (rows.graphPlaces.length > 0) {
    await tx.graphPlace.createMany({
      data: rows.graphPlaces.map((row) => ({
        novelId: id(row.novelId),
        entryId: id(row.entryId),
        workspaceId,
        x: row.x,
        y: row.y,
      })),
    });
  }

  // Mentions are derived data: index the new project in the background (ADR-061).
  const novelIds = rows.novels.map((novel) => id(novel.id));
  const scopes =
    context.kind === "series" && context.seriesId
      ? [{ novelId: null, seriesId: context.seriesId }]
      : novelIds.map((novelId) => ({ novelId, seriesId: null }));
  for (const scope of scopes) {
    await enqueueJob(tx, {
      type: "mentions.reindex_scope",
      workspaceId,
      scope: { novelId: scope.novelId, seriesId: scope.seriesId, nonce: "import" },
    });
  }
  const target = context.seriesId ?? novelIds[0] ?? "";
  await recordAudit(tx, {
    actorId: userId,
    action: "bundle.import",
    objectType: context.kind,
    objectId: target,
    requestId: context.requestId,
    metadata: {
      novels: rows.novels.length,
      scenes: rows.scenes.length,
      entries: rows.codexEntries.length,
      snippets: rows.snippets.length,
      pictures: rows.assets.length - rows.libraryAssets.length - rows.researchDocuments.length,
      images: rows.libraryAssets.length,
      research: rows.researchDocuments.length,
      calendars: rows.storyCalendars.length,
      events: rows.storyEvents.length,
      mapFeatures: rows.mapFeatures.length,
      warnings: context.warnings.length,
    },
  });
  return { seriesId: context.seriesId, novelIds };
}
