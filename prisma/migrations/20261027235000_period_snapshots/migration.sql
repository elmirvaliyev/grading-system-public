-- Roadmap B6/B7 (docs/08 §2.3–§2.4, decisions of 2026-10-27): closing, archiving and reopening periods.
-- ADDITIVE: snapshot tables and guards. No existing assessment, input or result changes.
--   PeriodSnapshot / PeriodSnapshotRow  what a closed period looked like; never changed or removed
--   a closed or archived period takes no change of its assessments, answers or results (any path)
--   allowed transitions only: DRAFT→ACTIVE→CLOSED→ARCHIVED, ARCHIVED→CLOSED→ACTIVE; no close without a snapshot

-- AlterTable
ALTER TABLE "EvaluationPeriod" ADD COLUMN     "reopenedAt" TIMESTAMPTZ(3),
ADD COLUMN     "reopenedBy" TEXT;

-- CreateTable
CREATE TABLE "PeriodSnapshot" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "periodId" INTEGER NOT NULL,
    "closeNo" INTEGER NOT NULL,
    "current" BOOLEAN NOT NULL DEFAULT true,
    "closedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedBy" TEXT NOT NULL,
    "asOf" DATE NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "versionName" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "labels" TEXT NOT NULL,
    "maxScore" TEXT NOT NULL,
    "gradeTable" TEXT NOT NULL,
    "populationCount" INTEGER NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '[]',

    CONSTRAINT "PeriodSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodSnapshotRow" (
    "id" SERIAL NOT NULL,
    "snapshotId" INTEGER NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "positionId" INTEGER NOT NULL,
    "pcode" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "positionActive" BOOLEAN NOT NULL,
    "assessmentStatus" TEXT NOT NULL,
    "inPopulation" BOOLEAN NOT NULL,
    "orgUnitId" INTEGER,
    "unit1Id" INTEGER,
    "unit2Id" INTEGER,
    "unit3Id" INTEGER,
    "curationHeadId" INTEGER,
    "kk" TEXT NOT NULL DEFAULT '00',
    "headcount" INTEGER NOT NULL,
    "currentBudget" TEXT NOT NULL,
    "marketMin" TEXT,
    "marketMax" TEXT,
    "totalScore" TEXT,
    "totalPct" TEXT,
    "grade" INTEGER,
    "salaryMin" TEXT,
    "salaryMid" TEXT,
    "salaryMax" TEXT,
    "breakdown" TEXT,
    "warnings" TEXT NOT NULL DEFAULT '[]',
    "context" TEXT NOT NULL,

    CONSTRAINT "PeriodSnapshotRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PeriodSnapshot_periodId_current_idx" ON "PeriodSnapshot"("periodId", "current");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodSnapshot_periodId_closeNo_key" ON "PeriodSnapshot"("periodId", "closeNo");

-- CreateIndex
CREATE INDEX "PeriodSnapshotRow_positionId_idx" ON "PeriodSnapshotRow"("positionId");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodSnapshotRow_snapshotId_positionId_key" ON "PeriodSnapshotRow"("snapshotId", "positionId");

-- AddForeignKey
ALTER TABLE "PeriodSnapshot" ADD CONSTRAINT "PeriodSnapshot_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodSnapshot" ADD CONSTRAINT "PeriodSnapshot_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "EvaluationPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodSnapshotRow" ADD CONSTRAINT "PeriodSnapshotRow_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "PeriodSnapshot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodSnapshotRow" ADD CONSTRAINT "PeriodSnapshotRow_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "Assessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeriodSnapshotRow" ADD CONSTRAINT "PeriodSnapshotRow_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Snapshots are history: rows never change; a snapshot is only marked as no longer current on reopening.
CREATE FUNCTION "period_snapshot_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A period snapshot is history and stays' USING ERRCODE = '42501'; END IF;
  IF NEW."current" IS DISTINCT FROM OLD."current" AND NOT (OLD."current" AND NOT NEW."current")
     OR (to_jsonb(NEW) - 'current') <> (to_jsonb(OLD) - 'current') THEN
    RAISE EXCEPTION 'A period snapshot is history and stays' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PeriodSnapshot_guard" BEFORE UPDATE OR DELETE ON "PeriodSnapshot" FOR EACH ROW EXECUTE FUNCTION "period_snapshot_guard"();
CREATE FUNCTION "period_snapshot_row_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A period snapshot is history and stays' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER "PeriodSnapshotRow_guard" BEFORE UPDATE OR DELETE ON "PeriodSnapshotRow" FOR EACH ROW EXECUTE FUNCTION "period_snapshot_row_guard"();

-- The status of a period, read with a share lock: a close (which locks the period for update) and a write
-- in the period wait for each other, and a write after the close sees it closed.
CREATE FUNCTION "period_is_frozen"(pid INTEGER) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  SELECT "status" INTO st FROM "EvaluationPeriod" WHERE "id" = pid FOR SHARE;
  RETURN st IN ('CLOSED', 'ARCHIVED');
END $$;

CREATE FUNCTION "assessment_frozen_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP <> 'INSERT' AND "period_is_frozen"(OLD."periodId")) OR (TG_OP <> 'DELETE' AND "period_is_frozen"(NEW."periodId")) THEN
    RAISE EXCEPTION 'The evaluation period is closed: its assessments, answers and results do not change' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Assessment_frozen_guard" BEFORE INSERT OR UPDATE OR DELETE ON "Assessment" FOR EACH ROW EXECUTE FUNCTION "assessment_frozen_guard"();

CREATE FUNCTION "assessment_part_frozen_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE aid INTEGER;
BEGIN
  aid := CASE WHEN TG_OP = 'DELETE' THEN OLD."assessmentId" ELSE NEW."assessmentId" END;
  IF "period_is_frozen"((SELECT "periodId" FROM "Assessment" WHERE "id" = aid))
     OR (TG_OP = 'UPDATE' AND OLD."assessmentId" <> NEW."assessmentId" AND "period_is_frozen"((SELECT "periodId" FROM "Assessment" WHERE "id" = OLD."assessmentId"))) THEN
    RAISE EXCEPTION 'The evaluation period is closed: its assessments, answers and results do not change' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AssessmentInput_frozen_guard" BEFORE INSERT OR UPDATE OR DELETE ON "AssessmentInput" FOR EACH ROW EXECUTE FUNCTION "assessment_part_frozen_guard"();
CREATE TRIGGER "AssessmentResult_frozen_guard" BEFORE INSERT OR UPDATE OR DELETE ON "AssessmentResult" FOR EACH ROW EXECUTE FUNCTION "assessment_part_frozen_guard"();

-- Status transitions; a closed or archived period keeps its name, dates and version.
CREATE FUNCTION "evaluation_period_transition_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'DRAFT' AND NEW."status" = 'ACTIVE') OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'CLOSED')
    OR (OLD."status" = 'CLOSED' AND NEW."status" IN ('ARCHIVED', 'ACTIVE')) OR (OLD."status" = 'ARCHIVED' AND NEW."status" = 'CLOSED')) THEN
    RAISE EXCEPTION 'This status change of an evaluation period is not allowed' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'ACTIVE' AND NEW."status" = 'CLOSED'
     AND NOT EXISTS (SELECT 1 FROM "PeriodSnapshot" s WHERE s."periodId" = NEW."id" AND s."current") THEN
    RAISE EXCEPTION 'An evaluation period is closed only with its snapshot' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" IN ('CLOSED', 'ARCHIVED') AND NEW."status" IN ('CLOSED', 'ARCHIVED')
     AND (NEW."name" <> OLD."name" OR NEW."startDate" IS DISTINCT FROM OLD."startDate" OR NEW."endDate" IS DISTINCT FROM OLD."endDate") THEN
    RAISE EXCEPTION 'A closed or archived period keeps its name and dates' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EvaluationPeriod_transition_guard" BEFORE UPDATE ON "EvaluationPeriod" FOR EACH ROW EXECUTE FUNCTION "evaluation_period_transition_guard"();
