import { z } from "zod";

// Asset library: images and maps (ADR-122) and the per-workspace storage limit (ADR-124).

export const LIBRARY_IMAGE_MAX_BYTES = 25 * 1024 * 1024;
export const LIBRARY_IMAGE_MAX_SIDE = 12_000;
/** Types read from the file's signature; SVG is refused because it can carry script. */
export const LIBRARY_IMAGE_ACCEPT = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const;
export const DEFAULT_STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
export const TAG_MAX = 20;

/** Where a library image lives: the whole library, a series or a novel. */
export const assetScopeSchema = z.discriminatedUnion("level", [
  z.strictObject({ level: z.literal("account") }),
  z.strictObject({ level: z.literal("series"), seriesId: z.uuid() }),
  z.strictObject({ level: z.literal("novel"), novelId: z.uuid() }),
]);
export type AssetScope = z.infer<typeof assetScopeSchema>;

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep this under ${String(max)} characters.`);
const tag = z.string().trim().min(1).max(40);
const tags = z
  .array(tag)
  .max(TAG_MAX, `Use up to ${String(TAG_MAX)} tags.`)
  .transform((list) => [...new Set(list)]);

const metadata = {
  title: z.string().trim().min(1, "Give the image a title.").max(200),
  caption: text(2000),
  altText: text(500),
  folder: text(80),
  tags,
  isMap: z.boolean(),
};

/** The form fields sent with an upload (multipart: text values). */
export const libraryUploadFieldsSchema = z.strictObject({
  title: metadata.title,
  caption: metadata.caption.default(""),
  altText: metadata.altText.default(""),
  folder: metadata.folder.default(""),
  tags: z
    .string()
    .default("[]")
    .transform((value, ctx) => {
      try {
        return tags.parse(JSON.parse(value));
      } catch {
        ctx.addIssue({ code: "custom", message: "Tags are not valid." });
        return z.NEVER;
      }
    }),
  isMap: z
    .enum(["true", "false"])
    .default("false")
    .transform((value) => value === "true"),
  scope: z
    .string()
    .default('{"level":"account"}')
    .transform((value, ctx) => {
      try {
        return assetScopeSchema.parse(JSON.parse(value));
      } catch {
        ctx.addIssue({ code: "custom", message: "Choose where the image belongs." });
        return z.NEVER;
      }
    }),
});
export type LibraryUploadFields = z.infer<typeof libraryUploadFieldsSchema>;

export const libraryAssetUpdateSchema = z.strictObject({
  expectedVersion: z.int().min(1),
  title: metadata.title.optional(),
  caption: metadata.caption.optional(),
  altText: metadata.altText.optional(),
  folder: metadata.folder.optional(),
  tags: tags.optional(),
  isMap: metadata.isMap.optional(),
});
export type LibraryAssetUpdate = z.infer<typeof libraryAssetUpdateSchema>;

export const LIBRARY_ASSET_ACTIONS = ["archive", "unarchive", "trash", "restore"] as const;
export const libraryAssetLifecycleSchema = z.strictObject({
  action: z.enum(LIBRARY_ASSET_ACTIONS),
  expectedVersion: z.int().min(1),
});

/** Show an image with a Codex entry or a scene. */
export const assetLinkSchema = z.union([
  z.strictObject({ entryId: z.uuid() }),
  z.strictObject({ sceneId: z.uuid() }),
]);
export type AssetLinkTarget = z.infer<typeof assetLinkSchema>;

export const libraryAssetListQuerySchema = z.strictObject({
  novelId: z.uuid().optional(),
  entryId: z.uuid().optional(),
  sceneId: z.uuid().optional(),
  folder: z.string().max(80).optional(),
  tag: z.string().max(40).optional(),
  q: z.string().max(200).optional(),
  view: z.enum(["active", "archived", "trash"]).default("active"),
});
export type LibraryAssetListQuery = z.infer<typeof libraryAssetListQuerySchema>;

export const storageQuotaUpdateSchema = z.strictObject({
  /** Whole gigabytes, 1 to 1000. */
  quotaGb: z.int().min(1).max(1000),
  expectedVersion: z.int().min(1),
});

export interface AssetLinkDto {
  kind: "entry" | "scene";
  id: string;
  title: string;
  /** The novel a scene belongs to (null for entries). */
  novelId: string | null;
}

export interface LibraryAssetDto {
  id: string;
  assetId: string;
  title: string;
  caption: string;
  altText: string;
  folder: string;
  tags: string[];
  isMap: boolean;
  scope: { level: "account" | "series" | "novel"; id: string | null; title: string };
  width: number;
  height: number;
  /** Bytes on disk, all sizes together. */
  storedBytes: number;
  originalName: string;
  version: number;
  archived: boolean;
  trashed: boolean;
  createdAt: string;
  updatedAt: string;
  links: AssetLinkDto[];
}

export interface StorageUsageDto {
  usedBytes: number;
  quotaBytes: number;
  /** The workspace's version, for changing the limit. */
  version: number;
  /** Bytes per kind of file, for the meter's legend. */
  byKind: { kind: string; bytes: number }[];
}

/** Served image sizes of a library image. */
export const libraryImageUrl = (assetId: string, size: "thumb" | "preview" | "original") =>
  `/api/v1/assets/${assetId}/${size}`;
