-- Roadmap B5/B9 (docs/08 §2.2, decisions of 2026-10-27): evaluation periods, apart from methodology versions.
-- One assessment of a position per PERIOD (was: per version). The assessments that exist are linked to an
-- initial period per version, made here; no result, input or version changes.
--   initial period: name "İlkin dövr (köçürülmüş)", start = the version's effectiveFrom (the day the data was
--   loaded, NOT an evaluation date — said in the note), end empty, migrated = true; ACTIVE for the active
--   version, ARCHIVED for an archived one (no snapshot exists for such a period: it was never closed).

-- CreateTable
CREATE TABLE "EvaluationPeriod" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "domain" TEXT NOT NULL DEFAULT 'GRADING',
    "name" TEXT NOT NULL,
    "startDate" DATE,
    "endDate" DATE,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "modelVersionId" INTEGER,
    "sourcePeriodId" INTEGER,
    "migrated" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "activatedAt" TIMESTAMPTZ(3),
    "activatedBy" TEXT,
    "closedAt" TIMESTAMPTZ(3),
    "closedBy" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "archivedBy" TEXT,
    CONSTRAINT "EvaluationPeriod_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EvaluationPeriod_companyId_domain_status_idx" ON "EvaluationPeriod"("companyId", "domain", "status");
ALTER TABLE "EvaluationPeriod" ADD CONSTRAINT "EvaluationPeriod_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EvaluationPeriod" ADD CONSTRAINT "EvaluationPeriod_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "EvaluationPeriod" ADD CONSTRAINT "EvaluationPeriod_sourcePeriodId_fkey" FOREIGN KEY ("sourcePeriodId") REFERENCES "EvaluationPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AlterTable: first nullable, filled below
ALTER TABLE "Assessment" ADD COLUMN "periodId" INTEGER, ADD COLUMN "status" TEXT NOT NULL DEFAULT 'COMPLETED', ADD COLUMN "copiedFromId" INTEGER;

-- The initial periods: one per version that has assessments
INSERT INTO "EvaluationPeriod" ("companyId", "domain", "name", "startDate", "endDate", "status", "modelVersionId", "migrated", "note", "createdBy", "createdAt", "updatedAt", "activatedAt", "activatedBy", "archivedAt", "archivedBy")
SELECT v."companyId", 'GRADING',
       CASE WHEN v."status" = 'ACTIVE' THEN 'İlkin dövr (köçürülmüş)' ELSE 'İlkin dövr (köçürülmüş) — ' || v."name" END,
       v."effectiveFrom"::date, NULL,
       CASE WHEN v."status" = 'ACTIVE' THEN 'ACTIVE' ELSE 'ARCHIVED' END,
       v."id", true,
       'Made by the migration from the assessments of model version "' || v."name" || '". The start date is the version''s effective date (when the data was loaded), not an evaluation date; no end date was known.',
       'migration', now(), now(),
       CASE WHEN v."status" = 'ACTIVE' THEN now() END, CASE WHEN v."status" = 'ACTIVE' THEN 'migration' END,
       CASE WHEN v."status" <> 'ACTIVE' THEN now() END, CASE WHEN v."status" <> 'ACTIVE' THEN 'migration' END
FROM "ModelVersion" v
WHERE EXISTS (SELECT 1 FROM "Assessment" a WHERE a."modelVersionId" = v."id")
ORDER BY v."id";
UPDATE "Assessment" a SET "periodId" = p."id" FROM "EvaluationPeriod" p WHERE p."migrated" AND p."modelVersionId" = a."modelVersionId";

ALTER TABLE "Assessment" ALTER COLUMN "periodId" SET NOT NULL;
-- one per period instead of one per version
DROP INDEX "Assessment_positionId_modelVersionId_key";
CREATE UNIQUE INDEX "Assessment_periodId_positionId_key" ON "Assessment"("periodId", "positionId");
CREATE INDEX "Assessment_periodId_status_idx" ON "Assessment"("periodId", "status");
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "EvaluationPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_copiedFromId_fkey" FOREIGN KEY ("copiedFromId") REFERENCES "Assessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Values
ALTER TABLE "EvaluationPeriod" ADD CONSTRAINT "EvaluationPeriod_values_check" CHECK (
  "status" IN ('DRAFT', 'ACTIVE', 'CLOSED', 'ARCHIVED') AND "domain" IN ('GRADING', 'COMPETENCY')
  AND length(btrim("name")) > 0 AND ("endDate" IS NULL OR "startDate" IS NULL OR "endDate" >= "startDate")
  AND ("status" = 'DRAFT' OR "domain" <> 'GRADING' OR "modelVersionId" IS NOT NULL));
-- one active grading period per company (decision of 2026-10-27)
CREATE UNIQUE INDEX "EvaluationPeriod_one_active_key" ON "EvaluationPeriod" ("companyId", "domain") WHERE "status" = 'ACTIVE';
ALTER TABLE "Assessment" ADD CONSTRAINT "Assessment_status_check" CHECK ("status" IN ('DRAFT', 'COMPLETED'));

-- A period keeps its version once it has been active; it is removed only as an empty draft.
CREATE FUNCTION "evaluation_period_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Only a draft period can be removed' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."activatedAt" IS NOT NULL AND NEW."modelVersionId" IS DISTINCT FROM OLD."modelVersionId" THEN
    RAISE EXCEPTION 'A period keeps its methodology version once it has been active' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."companyId" <> OLD."companyId" THEN
    RAISE EXCEPTION 'A period stays in its company' USING ERRCODE = '23514';
  END IF;
  IF NEW."modelVersionId" IS NOT NULL AND (SELECT "companyId" FROM "ModelVersion" WHERE "id" = NEW."modelVersionId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A period and its methodology version must belong to one company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EvaluationPeriod_guard" BEFORE INSERT OR UPDATE OR DELETE ON "EvaluationPeriod" FOR EACH ROW EXECUTE FUNCTION "evaluation_period_guard"();

-- An assessment uses the version of its period, and its position belongs to the period's company.
CREATE FUNCTION "assessment_period_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD;
BEGIN
  SELECT "modelVersionId", "companyId" INTO p FROM "EvaluationPeriod" WHERE "id" = NEW."periodId";
  IF p."modelVersionId" IS DISTINCT FROM NEW."modelVersionId" THEN
    RAISE EXCEPTION 'An assessment must use the methodology version of its period' USING ERRCODE = '23514';
  END IF;
  IF (SELECT "companyId" FROM "Position" WHERE "id" = NEW."positionId") IS DISTINCT FROM p."companyId" THEN
    RAISE EXCEPTION 'An assessment and its period must belong to one company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Assessment_period_guard" BEFORE INSERT OR UPDATE OF "periodId", "modelVersionId", "positionId" ON "Assessment" FOR EACH ROW EXECUTE FUNCTION "assessment_period_guard"();
