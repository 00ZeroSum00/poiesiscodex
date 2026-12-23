import { z } from "zod";
import { MAX_REGION_POINTS, pointsProblem } from "@/shared/atlas/geometry.ts";
import { labelColorSchema, type LabelColor } from "@/shared/schemas/structure.ts";

// Atlas (P14-04, ADR-129): layers and features on a library image marked Map.

export const FEATURE_KINDS = ["marker", "region"] as const;
export type MapFeatureKind = (typeof FEATURE_KINDS)[number];

const required = (max: number) =>
  z
    .string()
    .trim()
    .min(1, "Enter a name.")
    .max(max, `Keep this under ${String(max)} characters.`);

const notes = z.string().trim().max(5000, "Keep this under 5000 characters.");

const fraction = z
  .number("Use a number from 0 to 1.")
  .refine(Number.isFinite, "Use a number from 0 to 1.")
  .min(0, "Every point must be on the map.")
  .max(1, "Every point must be on the map.");

export const mapPointSchema = z.strictObject({ x: fraction, y: fraction });

const points = z.array(mapPointSchema).min(1).max(MAX_REGION_POINTS);

const uniqueIds = z
  .array(z.uuid())
  .max(50, "Link at most 50.")
  .refine((list) => new Set(list).size === list.length, "Listed twice.");

export const layerCreateSchema = z.strictObject({
  name: required(80),
  shownByDefault: z.boolean().default(true),
});
export type LayerCreate = z.infer<typeof layerCreateSchema>;

export const layerUpdateSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    name: required(80).optional(),
    shownByDefault: z.boolean().optional(),
  })
  .refine((value) => value.name !== undefined || value.shownByDefault !== undefined, {
    error: "Nothing to change.",
  });
export type LayerUpdate = z.infer<typeof layerUpdateSchema>;

export const versionOnlySchema = z.strictObject({ expectedVersion: z.int().min(1) });

/** Every layer of the map, in the new order, each with the version last seen. */
export const layerOrderSchema = z.strictObject({
  layers: z
    .array(z.strictObject({ id: z.uuid(), expectedVersion: z.int().min(1) }))
    .min(1)
    .max(50)
    .refine((list) => new Set(list.map((l) => l.id)).size === list.length, "Listed twice."),
});
export type LayerOrder = z.infer<typeof layerOrderSchema>;

export const featureCreateSchema = z
  .strictObject({
    kind: z.enum(FEATURE_KINDS),
    label: required(120),
    notes: notes.default(""),
    color: labelColorSchema.nullable().default(null),
    /** null: on no layer (always shown). */
    layerId: z.uuid().nullable().default(null),
    points,
    entryIds: uniqueIds.default([]),
    sceneIds: uniqueIds.default([]),
  })
  .superRefine((value, ctx) => {
    const problem = pointsProblem(value.kind, value.points);
    if (problem) ctx.addIssue({ code: "custom", path: ["points"], message: problem });
  });
export type FeatureCreate = z.infer<typeof featureCreateSchema>;

/** The kind is fixed; points are checked against it by the service. */
export const featureUpdateSchema = z
  .strictObject({
    expectedVersion: z.int().min(1),
    label: required(120).optional(),
    notes: notes.optional(),
    color: labelColorSchema.nullable().optional(),
    layerId: z.uuid().nullable().optional(),
    points: points.optional(),
    /** The whole set of linked entries and scenes (links not listed are removed). */
    entryIds: uniqueIds.optional(),
    sceneIds: uniqueIds.optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== "expectedVersion"), {
    error: "Nothing to change.",
  });
export type FeatureUpdate = z.infer<typeof featureUpdateSchema>;

export const mapListQuerySchema = z.strictObject({
  show: z.enum(["active", "archived"]).default("active"),
});
export type MapListQuery = z.infer<typeof mapListQuerySchema>;

/**
 * Features linked to one entry or one scene, on the maps a novel can see. Exactly one is
 * needed; that is checked after access, so a novel of another workspace is never "invalid".
 */
export const featureListQuerySchema = z
  .strictObject({ entryId: z.uuid().optional(), sceneId: z.uuid().optional() })
  .refine((value) => !(value.entryId && value.sceneId), "Give an entry or a scene, not both.");
export type FeatureListQuery = z.infer<typeof featureListQuerySchema>;

export interface MapScopeDto {
  level: "account" | "series" | "novel";
  id: string | null;
  title: string;
}

export interface MapSummaryDto {
  /** The library image's id. */
  id: string;
  /** The stored file, for `libraryImageUrl`. */
  assetId: string;
  title: string;
  altText: string;
  scope: MapScopeDto;
  width: number | null;
  height: number | null;
  archived: boolean;
  trashed: boolean;
  layerCount: number;
  featureCount: number;
  /** The library image's version. */
  version: number;
}

export interface MapLayerDto {
  id: string;
  name: string;
  position: number;
  shownByDefault: boolean;
  featureCount: number;
  version: number;
}

export interface MapFeatureDto {
  id: string;
  mapId: string;
  mapTitle: string;
  layerId: string | null;
  kind: MapFeatureKind;
  label: string;
  notes: string;
  color: LabelColor | null;
  points: { x: number; y: number }[];
  entries: { id: string; name: string; type: string; available: boolean }[];
  scenes: { id: string; title: string; novelId: string; available: boolean }[];
  version: number;
}

export interface MapDto extends MapSummaryDto {
  layers: MapLayerDto[];
  features: MapFeatureDto[];
}
