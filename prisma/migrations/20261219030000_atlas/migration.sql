-- CreateEnum
CREATE TYPE "MapFeatureKind" AS ENUM ('marker', 'region');

-- CreateTable
CREATE TABLE "MapLayer" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "libraryAssetId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "shownByDefault" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MapLayer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MapFeature" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "libraryAssetId" UUID NOT NULL,
    "layerId" UUID,
    "kind" "MapFeatureKind" NOT NULL,
    "label" TEXT NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "color" TEXT,
    "xs" DOUBLE PRECISION[],
    "ys" DOUBLE PRECISION[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MapFeature_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MapFeatureLink" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "featureId" UUID NOT NULL,
    "entryId" UUID,
    "sceneId" UUID,
    "novelId" UUID,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MapFeatureLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MapLayer_libraryAssetId_position_idx" ON "MapLayer"("libraryAssetId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "MapLayer_id_libraryAssetId_key" ON "MapLayer"("id", "libraryAssetId");

-- CreateIndex
CREATE INDEX "MapFeature_libraryAssetId_idx" ON "MapFeature"("libraryAssetId");

-- CreateIndex
CREATE INDEX "MapFeature_layerId_idx" ON "MapFeature"("layerId");

-- CreateIndex
CREATE UNIQUE INDEX "MapFeature_id_workspaceId_key" ON "MapFeature"("id", "workspaceId");

-- CreateIndex
CREATE INDEX "MapFeatureLink_entryId_idx" ON "MapFeatureLink"("entryId");

-- CreateIndex
CREATE INDEX "MapFeatureLink_sceneId_idx" ON "MapFeatureLink"("sceneId");

-- CreateIndex
CREATE UNIQUE INDEX "MapFeatureLink_featureId_entryId_key" ON "MapFeatureLink"("featureId", "entryId");

-- CreateIndex
CREATE UNIQUE INDEX "MapFeatureLink_featureId_sceneId_key" ON "MapFeatureLink"("featureId", "sceneId");

-- AddForeignKey
ALTER TABLE "MapLayer" ADD CONSTRAINT "MapLayer_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapLayer" ADD CONSTRAINT "MapLayer_libraryAssetId_workspaceId_fkey" FOREIGN KEY ("libraryAssetId", "workspaceId") REFERENCES "LibraryAsset"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeature" ADD CONSTRAINT "MapFeature_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeature" ADD CONSTRAINT "MapFeature_libraryAssetId_workspaceId_fkey" FOREIGN KEY ("libraryAssetId", "workspaceId") REFERENCES "LibraryAsset"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeature" ADD CONSTRAINT "MapFeature_layerId_libraryAssetId_fkey" FOREIGN KEY ("layerId", "libraryAssetId") REFERENCES "MapLayer"("id", "libraryAssetId") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeatureLink" ADD CONSTRAINT "MapFeatureLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeatureLink" ADD CONSTRAINT "MapFeatureLink_featureId_workspaceId_fkey" FOREIGN KEY ("featureId", "workspaceId") REFERENCES "MapFeature"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeatureLink" ADD CONSTRAINT "MapFeatureLink_entryId_workspaceId_fkey" FOREIGN KEY ("entryId", "workspaceId") REFERENCES "CodexEntry"("id", "workspaceId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MapFeatureLink" ADD CONSTRAINT "MapFeatureLink_sceneId_novelId_fkey" FOREIGN KEY ("sceneId", "novelId") REFERENCES "Scene"("id", "novelId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Checks (ADR-129): the database refuses what the service refuses.
ALTER TABLE "MapLayer"
  ADD CONSTRAINT "MapLayer_name_check" CHECK (char_length("name") BETWEEN 1 AND 80),
  ADD CONSTRAINT "MapLayer_position_check" CHECK ("position" BETWEEN 0 AND 49),
  ADD CONSTRAINT "MapLayer_version_check" CHECK ("version" >= 1);

ALTER TABLE "MapFeature"
  ADD CONSTRAINT "MapFeature_label_check" CHECK (char_length("label") BETWEEN 1 AND 120),
  ADD CONSTRAINT "MapFeature_notes_check" CHECK (char_length("notes") <= 5000),
  ADD CONSTRAINT "MapFeature_version_check" CHECK ("version" >= 1),
  -- One point for a marker, 3–200 for a region; as many x as y; every value a fraction 0–1
  -- of the image (NaN is greater than every number, so it fails "<= 1").
  ADD CONSTRAINT "MapFeature_points_check" CHECK (
    "xs" IS NOT NULL AND "ys" IS NOT NULL
    AND array_ndims("xs") = 1 AND array_ndims("ys") = 1
    AND cardinality("xs") = cardinality("ys")
    AND (
      ("kind" = 'marker' AND cardinality("xs") = 1)
      OR ("kind" = 'region' AND cardinality("xs") BETWEEN 3 AND 200)
    )
    AND 0 <= ALL ("xs") AND 1 >= ALL ("xs")
    AND 0 <= ALL ("ys") AND 1 >= ALL ("ys")
  );

ALTER TABLE "MapFeatureLink" ADD CONSTRAINT "MapFeatureLink_one_target_check" CHECK (
  ("entryId" IS NULL) <> ("sceneId" IS NULL)
  AND ("sceneId" IS NULL) = ("novelId" IS NULL)
);
