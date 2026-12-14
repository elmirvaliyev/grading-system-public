-- Competency assessments, after G3 (docs/12 §7.9, 2026-11-02): the structure an assessment was created in, kept with
-- its snapshot, so the archive applies a structure scope by the units recorded then — not by today's tree.
--   homeUnitId          the assessed position's home unit (its deepest structure level, as scope.ts) at creation
--   unitPathIds         that unit and its ancestors, root first, at creation
--   structureVersionId  the company's ACTIVE structure version at creation, when there is one (no FK: a reference)
--   scopeRecordedAt     when these were recorded; NULL = an assessment created before this migration
-- The database fills them itself when an assessment is inserted (whatever the request sent), from the position and
-- the unit tree of that moment; afterwards the context guard keeps them (they are not among its changeable columns).
-- Existing rows are NOT filled: today's structure is no record of the past. They stay NULL / empty, and a user with
-- a structure scope does not see them (src/core/competency-archive.ts); company-wide access sees them as before.

ALTER TABLE "CompetencyAssessment" ADD COLUMN "homeUnitId" INTEGER, ADD COLUMN "unitPathIds" INTEGER[] NOT NULL DEFAULT '{}',
  ADD COLUMN "structureVersionId" INTEGER, ADD COLUMN "scopeRecordedAt" TIMESTAMPTZ(3);
CREATE INDEX "CompetencyAssessment_unitPathIds_idx" ON "CompetencyAssessment" USING GIN ("unitPathIds");
CREATE INDEX "CompetencyAssessment_homeUnitId_idx" ON "CompetencyAssessment"("homeUnitId");

CREATE FUNCTION "nexora_competency_assessment_scope_snapshot"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE home INTEGER;
BEGIN
  SELECT coalesce(p."unit3Id", p."unit2Id", p."unit1Id") INTO home FROM "Position" p WHERE p."id" = NEW."positionId";
  NEW."homeUnitId" := home;
  NEW."unitPathIds" := coalesce((
    WITH RECURSIVE up AS (
      SELECT u."id", u."parentId", 0 AS depth FROM "OrganisationalUnit" u WHERE u."id" = home
      UNION ALL
      SELECT u."id", u."parentId", up.depth + 1 FROM "OrganisationalUnit" u JOIN up ON u."id" = up."parentId" WHERE up.depth < 50
    ) SELECT array_agg("id" ORDER BY depth DESC) FROM up), '{}');
  NEW."structureVersionId" := (SELECT v."id" FROM "StructureVersion" v WHERE v."companyId" = NEW."companyId" AND v."status" = 'ACTIVE' ORDER BY v."id" DESC LIMIT 1);
  NEW."scopeRecordedAt" := CURRENT_TIMESTAMP;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyAssessment_scope_snapshot" BEFORE INSERT ON "CompetencyAssessment" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_assessment_scope_snapshot"();
