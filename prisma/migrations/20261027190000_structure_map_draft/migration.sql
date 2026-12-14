-- Roadmap B4.4: a DRAFT of the structure coding map, kept apart from the active tree (docs/09 §2.4/§2.5).
-- ADDITIVE ONLY: three new tables. Nothing existing changes; a draft never writes to OrgUnit, Curation,
-- positions or any grading input. Applying a draft does not exist yet.

-- CreateTable
CREATE TABLE "StructureMapDraft" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "baseHash" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "StructureMapDraft_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "StructureMapDraftUnit" (
    "id" SERIAL NOT NULL,
    "draftId" INTEGER NOT NULL,
    "orgUnitId" INTEGER NOT NULL,
    "decision" TEXT NOT NULL,
    "segmentId" INTEGER,
    "curationId" INTEGER,
    "updatedBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "StructureMapDraftUnit_pkey" PRIMARY KEY ("id")
);
-- CreateTable
CREATE TABLE "StructureMapDraftCuration" (
    "id" SERIAL NOT NULL,
    "draftId" INTEGER NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT,
    "headPositionId" INTEGER,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "StructureMapDraftCuration_pkey" PRIMARY KEY ("id")
);
-- CreateIndex
CREATE INDEX "StructureMapDraft_companyId_status_idx" ON "StructureMapDraft"("companyId", "status");
-- CreateIndex
CREATE UNIQUE INDEX "StructureMapDraftUnit_draftId_orgUnitId_key" ON "StructureMapDraftUnit"("draftId", "orgUnitId");
-- AddForeignKey
ALTER TABLE "StructureMapDraft" ADD CONSTRAINT "StructureMapDraft_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "StructureMapDraftUnit" ADD CONSTRAINT "StructureMapDraftUnit_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "StructureMapDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "StructureMapDraftUnit" ADD CONSTRAINT "StructureMapDraftUnit_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "StructureMapDraftUnit" ADD CONSTRAINT "StructureMapDraftUnit_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "CodeSegment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "StructureMapDraftUnit" ADD CONSTRAINT "StructureMapDraftUnit_curationId_fkey" FOREIGN KEY ("curationId") REFERENCES "StructureMapDraftCuration"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "StructureMapDraftCuration" ADD CONSTRAINT "StructureMapDraftCuration_draftId_fkey" FOREIGN KEY ("draftId") REFERENCES "StructureMapDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- AddForeignKey
ALTER TABLE "StructureMapDraftCuration" ADD CONSTRAINT "StructureMapDraftCuration_headPositionId_fkey" FOREIGN KEY ("headPositionId") REFERENCES "Position"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ── value rules ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "StructureMapDraft" ADD CONSTRAINT "StructureMapDraft_status_check" CHECK ("status" IN ('OPEN', 'DISCARDED'));
-- a decision is a coding level (LEVEL + segment) or an explicit "not coded" (EXCLUDED, no segment)
ALTER TABLE "StructureMapDraftUnit" ADD CONSTRAINT "StructureMapDraftUnit_decision_check"
  CHECK (("decision" = 'LEVEL' AND "segmentId" IS NOT NULL) OR ("decision" = 'EXCLUDED' AND "segmentId" IS NULL AND "curationId" IS NULL));

-- ── one company per draft: its units, its levels, its curations and their curator positions ───────
CREATE FUNCTION "structure_map_draft_unit_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft_company integer; other integer;
BEGIN
  SELECT "companyId" INTO draft_company FROM "StructureMapDraft" WHERE "id" = NEW."draftId";
  SELECT "companyId" INTO other FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId";
  IF other IS DISTINCT FROM draft_company THEN
    RAISE EXCEPTION 'A draft and its organisational units must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."segmentId" IS NOT NULL THEN
    SELECT sc."companyId" INTO other FROM "CodeSegment" s JOIN "CodeScheme" sc ON sc."id" = s."schemeId" WHERE s."id" = NEW."segmentId";
    IF other IS DISTINCT FROM draft_company THEN
      RAISE EXCEPTION 'A draft and its coding levels must belong to one company' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."curationId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "StructureMapDraftCuration" WHERE "id" = NEW."curationId" AND "draftId" = NEW."draftId") THEN
    RAISE EXCEPTION 'A planned curation must belong to the same draft' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "StructureMapDraftUnit_guard" BEFORE INSERT OR UPDATE ON "StructureMapDraftUnit" FOR EACH ROW EXECUTE FUNCTION "structure_map_draft_unit_guard"();

CREATE FUNCTION "structure_map_draft_curation_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE draft_company integer; head_company integer;
BEGIN
  IF NEW."headPositionId" IS NOT NULL THEN
    SELECT "companyId" INTO draft_company FROM "StructureMapDraft" WHERE "id" = NEW."draftId";
    SELECT "companyId" INTO head_company FROM "Position" WHERE "id" = NEW."headPositionId";
    IF head_company IS DISTINCT FROM draft_company THEN
      RAISE EXCEPTION 'A planned curation and its curator position must belong to one company' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "StructureMapDraftCuration_guard" BEFORE INSERT OR UPDATE ON "StructureMapDraftCuration" FOR EACH ROW EXECUTE FUNCTION "structure_map_draft_curation_guard"();
