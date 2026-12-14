-- Competency assessment, stage G2 (docs/12-position-competencies-plan.md, 2026-10-31): versioned assessment models,
-- competency periods (apart from grading periods), and assessments that keep the context they were created with
-- (employee, assignment, position, reference date, model, profile and scale versions, names, required levels,
-- weights), with answers by author, the rater history and the status history. No rows are written here.

-- CreateTable
CREATE TABLE "CompetencyModel" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAz" TEXT,
    "descriptionEn" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CompetencyModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyModelVersion" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "modelId" INTEGER NOT NULL,
    "no" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "weighted" BOOLEAN NOT NULL DEFAULT false,
    "raters" TEXT NOT NULL DEFAULT '["MANAGER"]',
    "requireAllAnswers" BOOLEAN NOT NULL DEFAULT true,
    "commentRequired" BOOLEAN NOT NULL DEFAULT false,
    "lockedAt" TIMESTAMPTZ(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "activatedAt" TIMESTAMPTZ(3),
    "activatedBy" TEXT,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CompetencyModelVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyPeriod" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "referenceDate" DATE NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "activatedAt" TIMESTAMPTZ(3),
    "activatedBy" TEXT,

    CONSTRAINT "CompetencyPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyAssessment" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "periodId" INTEGER NOT NULL,
    "employeeId" INTEGER NOT NULL,
    "assignmentId" INTEGER NOT NULL,
    "isPrimary" BOOLEAN NOT NULL,
    "positionId" INTEGER NOT NULL,
    "employeeNo" TEXT NOT NULL,
    "employeeName" TEXT NOT NULL,
    "pcode" TEXT NOT NULL,
    "positionTitle" TEXT NOT NULL,
    "structurePath" TEXT NOT NULL,
    "referenceDate" DATE NOT NULL,
    "modelVersionId" INTEGER NOT NULL,
    "weighted" BOOLEAN NOT NULL,
    "profileId" INTEGER NOT NULL,
    "scaleVersionId" INTEGER NOT NULL,
    "scaleLevels" TEXT NOT NULL,
    "warnings" TEXT NOT NULL DEFAULT '[]',
    "raterUserId" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "overallComment" TEXT,
    "weightedSum" TEXT,
    "weightSum" TEXT,
    "finalScore" TEXT,
    "returnReason" TEXT,
    "submittedAt" TIMESTAMPTZ(3),
    "submittedBy" TEXT,
    "completedAt" TIMESTAMPTZ(3),
    "completedBy" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "publishedBy" TEXT,
    "cancelledAt" TIMESTAMPTZ(3),
    "cancelledBy" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CompetencyAssessment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyAssessmentItem" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "competencyId" INTEGER NOT NULL,
    "profileId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAz" TEXT,
    "descriptionEn" TEXT,
    "requiredLevelId" INTEGER NOT NULL,
    "requiredScore" TEXT NOT NULL,
    "requiredNameAz" TEXT NOT NULL,
    "requiredNameEn" TEXT NOT NULL,
    "profileWeight" TEXT,
    "weight" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "supersededAt" TIMESTAMPTZ(3),
    "supersededBy" TEXT,

    CONSTRAINT "CompetencyAssessmentItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyAnswer" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "itemId" INTEGER NOT NULL,
    "levelId" INTEGER NOT NULL,
    "score" TEXT NOT NULL,
    "comment" TEXT,
    "authorUserId" INTEGER,
    "authorName" TEXT NOT NULL,
    "current" BOOLEAN NOT NULL DEFAULT true,
    "endedAt" TIMESTAMPTZ(3),
    "endReason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CompetencyAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyRaterAssignment" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "userName" TEXT NOT NULL,
    "raterEmployeeId" INTEGER,
    "basis" TEXT NOT NULL,
    "reason" TEXT,
    "assignedBy" TEXT NOT NULL,
    "assignedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMPTZ(3),
    "endedBy" TEXT,
    "answersDecision" TEXT,

    CONSTRAINT "CompetencyRaterAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyAssessmentEvent" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "assessmentId" INTEGER NOT NULL,
    "fromStatus" TEXT,
    "toStatus" TEXT NOT NULL,
    "reason" TEXT,
    "byName" TEXT NOT NULL,
    "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompetencyAssessmentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompetencyModel_companyId_code_key" ON "CompetencyModel"("companyId", "code");

-- CreateIndex
CREATE INDEX "CompetencyModelVersion_companyId_idx" ON "CompetencyModelVersion"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "CompetencyModelVersion_modelId_no_key" ON "CompetencyModelVersion"("modelId", "no");

-- CreateIndex
CREATE INDEX "CompetencyPeriod_companyId_status_idx" ON "CompetencyPeriod"("companyId", "status");

-- CreateIndex
CREATE INDEX "CompetencyAssessment_periodId_status_idx" ON "CompetencyAssessment"("periodId", "status");

-- CreateIndex
CREATE INDEX "CompetencyAssessment_raterUserId_status_idx" ON "CompetencyAssessment"("raterUserId", "status");

-- CreateIndex
CREATE INDEX "CompetencyAssessment_employeeId_idx" ON "CompetencyAssessment"("employeeId");

-- CreateIndex
CREATE INDEX "CompetencyAssessmentItem_assessmentId_idx" ON "CompetencyAssessmentItem"("assessmentId");

-- CreateIndex
CREATE INDEX "CompetencyAnswer_assessmentId_idx" ON "CompetencyAnswer"("assessmentId");

-- CreateIndex
CREATE INDEX "CompetencyAnswer_itemId_idx" ON "CompetencyAnswer"("itemId");

-- CreateIndex
CREATE INDEX "CompetencyRaterAssignment_assessmentId_idx" ON "CompetencyRaterAssignment"("assessmentId");

-- CreateIndex
CREATE INDEX "CompetencyAssessmentEvent_assessmentId_idx" ON "CompetencyAssessmentEvent"("assessmentId");

-- AddForeignKey
ALTER TABLE "CompetencyModel" ADD CONSTRAINT "CompetencyModel_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyModelVersion" ADD CONSTRAINT "CompetencyModelVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyModelVersion" ADD CONSTRAINT "CompetencyModelVersion_modelId_fkey" FOREIGN KEY ("modelId") REFERENCES "CompetencyModel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyPeriod" ADD CONSTRAINT "CompetencyPeriod_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyPeriod" ADD CONSTRAINT "CompetencyPeriod_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "CompetencyModelVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "CompetencyPeriod"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "EmployeeAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "CompetencyModelVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PositionCompetencyProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_scaleVersionId_fkey" FOREIGN KEY ("scaleVersionId") REFERENCES "CompetencyScaleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_raterUserId_fkey" FOREIGN KEY ("raterUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessmentItem" ADD CONSTRAINT "CompetencyAssessmentItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessmentItem" ADD CONSTRAINT "CompetencyAssessmentItem_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "CompetencyAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessmentItem" ADD CONSTRAINT "CompetencyAssessmentItem_competencyId_fkey" FOREIGN KEY ("competencyId") REFERENCES "Competency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAnswer" ADD CONSTRAINT "CompetencyAnswer_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAnswer" ADD CONSTRAINT "CompetencyAnswer_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "CompetencyAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAnswer" ADD CONSTRAINT "CompetencyAnswer_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "CompetencyAssessmentItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyRaterAssignment" ADD CONSTRAINT "CompetencyRaterAssignment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyRaterAssignment" ADD CONSTRAINT "CompetencyRaterAssignment_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "CompetencyAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyRaterAssignment" ADD CONSTRAINT "CompetencyRaterAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessmentEvent" ADD CONSTRAINT "CompetencyAssessmentEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyAssessmentEvent" ADD CONSTRAINT "CompetencyAssessmentEvent_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "CompetencyAssessment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── rules Prisma cannot express ────────────────────────────────────────────────────────────────────────
ALTER TABLE "CompetencyModelVersion" ADD CONSTRAINT "CompetencyModelVersion_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED'));
ALTER TABLE "CompetencyPeriod" ADD CONSTRAINT "CompetencyPeriod_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'CLOSED', 'ARCHIVED'));
ALTER TABLE "CompetencyPeriod" ADD CONSTRAINT "CompetencyPeriod_dates_check" CHECK ("startDate" <= "endDate" AND "referenceDate" BETWEEN "startDate" AND "endDate");
ALTER TABLE "CompetencyAssessment" ADD CONSTRAINT "CompetencyAssessment_status_check" CHECK ("status" IN ('DRAFT', 'SUBMITTED', 'RETURNED', 'COMPLETED', 'PUBLISHED', 'CANCELLED'));
ALTER TABLE "CompetencyAssessmentItem" ADD CONSTRAINT "CompetencyAssessmentItem_weight_check" CHECK ("weight" ~ '^[0-9]+(\.[0-9]+)?$' AND "weight"::numeric > 0);
ALTER TABLE "CompetencyRaterAssignment" ADD CONSTRAINT "CompetencyRaterAssignment_basis_check" CHECK ("basis" IN ('REPORTS_TO', 'HR_CHOICE') AND ("basis" = 'REPORTS_TO' OR coalesce(btrim("reason"), '') <> ''));

CREATE UNIQUE INDEX "CompetencyModelVersion_one_active" ON "CompetencyModelVersion"("modelId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "CompetencyModelVersion_one_draft" ON "CompetencyModelVersion"("modelId") WHERE "status" = 'DRAFT';
-- one live assessment per period, employee and assignment: no accidental duplicate
CREATE UNIQUE INDEX "CompetencyAssessment_one_live" ON "CompetencyAssessment"("periodId", "employeeId", "assignmentId") WHERE "status" <> 'CANCELLED';
CREATE UNIQUE INDEX "CompetencyAnswer_one_current" ON "CompetencyAnswer"("itemId") WHERE "current";
CREATE UNIQUE INDEX "CompetencyRaterAssignment_one_current" ON "CompetencyRaterAssignment"("assessmentId") WHERE "endedAt" IS NULL;

-- ── model versions: status order; a version used by a period keeps its rules ─────────────────────────────
CREATE FUNCTION "nexora_competency_model_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' OR OLD."lockedAt" IS NOT NULL THEN RAISE EXCEPTION 'A competency model version that was in use is history and stays' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF (SELECT "companyId" FROM "CompetencyModel" WHERE "id" = NEW."modelId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A competency model version belongs to the company of its model (another company)' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."lockedAt" IS NOT NULL THEN RAISE EXCEPTION 'A new competency model version starts unlocked' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."modelId" <> OLD."modelId" OR NEW."companyId" <> OLD."companyId" OR NEW."no" <> OLD."no" THEN
    RAISE EXCEPTION 'A competency model version keeps its model and number' USING ERRCODE = '23514';
  END IF;
  IF OLD."lockedAt" IS NOT NULL AND (NEW."lockedAt" IS DISTINCT FROM OLD."lockedAt" OR NEW."weighted" <> OLD."weighted" OR NEW."raters" <> OLD."raters"
       OR NEW."requireAllAnswers" <> OLD."requireAllAnswers" OR NEW."commentRequired" <> OLD."commentRequired") THEN
    RAISE EXCEPTION 'A competency model version used by a period keeps its rules (create a new version)' USING ERRCODE = '42501';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT ((OLD."status" = 'DRAFT' AND NEW."status" = 'ACTIVE') OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'ARCHIVED')) THEN
    RAISE EXCEPTION 'This status change of a competency model version is not allowed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyModelVersion_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyModelVersion" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_model_version_guard"();

-- ── periods: a draft changes freely; an active period keeps its model version, dates and reference date ─────
CREATE FUNCTION "nexora_competency_period_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'A competency period that was activated is history and stays' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  SELECT "companyId", "status" INTO v FROM "CompetencyModelVersion" WHERE "id" = NEW."modelVersionId";
  IF v."companyId" IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A competency period uses a model of its own company (another company)' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN RAISE EXCEPTION 'A competency period starts as a draft' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."companyId" <> OLD."companyId" THEN RAISE EXCEPTION 'A competency period keeps its company' USING ERRCODE = '23514'; END IF;
  IF OLD."status" <> 'DRAFT' AND (NEW."modelVersionId" <> OLD."modelVersionId" OR NEW."referenceDate" <> OLD."referenceDate"
       OR NEW."startDate" <> OLD."startDate" OR NEW."endDate" <> OLD."endDate") THEN
    RAISE EXCEPTION 'An active competency period keeps its model version, dates and reference date' USING ERRCODE = '42501';
  END IF;
  -- closing and the archive come with stage G3
  IF NEW."status" <> OLD."status" AND NOT (OLD."status" = 'DRAFT' AND NEW."status" = 'ACTIVE') THEN
    RAISE EXCEPTION 'This status change of a competency period is not available' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'ACTIVE' AND OLD."status" = 'DRAFT' AND v."status" = 'DRAFT' THEN
    RAISE EXCEPTION 'A competency period is activated with an active model version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyPeriod_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyPeriod" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_period_guard"();

-- activating a period locks its model version
CREATE FUNCTION "nexora_competency_period_lock_model"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status" = 'ACTIVE' AND OLD."status" = 'DRAFT' THEN
    UPDATE "CompetencyModelVersion" SET "lockedAt" = CURRENT_TIMESTAMP WHERE "id" = NEW."modelVersionId" AND "lockedAt" IS NULL;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "CompetencyPeriod_lock_model" AFTER UPDATE OF "status" ON "CompetencyPeriod" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_period_lock_model"();

-- ── assessments: the context is fixed; the work status moves along its order; a published one never changes ──
CREATE FUNCTION "nexora_competency_assessment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD; a RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A competency assessment is history and stays (it is cancelled, not deleted)' USING ERRCODE = '42501'; END IF;
  IF NEW."raterUserId" IS NOT NULL AND (SELECT "companyId" FROM "User" WHERE "id" = NEW."raterUserId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'The rater of a competency assessment is a user of its company (another company)' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT "companyId", "status", "modelVersionId" INTO p FROM "CompetencyPeriod" WHERE "id" = NEW."periodId";
    IF p."status" <> 'ACTIVE' THEN RAISE EXCEPTION 'Competency assessments are created in an active period only' USING ERRCODE = '23514'; END IF;
    SELECT "companyId", "employeeId", "positionId" INTO a FROM "EmployeeAssignment" WHERE "id" = NEW."assignmentId";
    IF p."companyId" <> NEW."companyId" OR a."companyId" <> NEW."companyId" OR (SELECT "companyId" FROM "Employee" WHERE "id" = NEW."employeeId") <> NEW."companyId"
       OR (SELECT "companyId" FROM "PositionCompetencyProfile" WHERE "id" = NEW."profileId") <> NEW."companyId"
       OR (SELECT "companyId" FROM "CompetencyScaleVersion" WHERE "id" = NEW."scaleVersionId") <> NEW."companyId" THEN
      RAISE EXCEPTION 'A competency assessment refers to records of one company only (another company)' USING ERRCODE = '23514';
    END IF;
    IF a."employeeId" <> NEW."employeeId" OR a."positionId" <> NEW."positionId" OR p."modelVersionId" <> NEW."modelVersionId"
       OR (SELECT "positionId" FROM "PositionCompetencyProfile" WHERE "id" = NEW."profileId") <> NEW."positionId" THEN
      RAISE EXCEPTION 'A competency assessment rests on the assignment, position, profile and model of its period' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" <> 'DRAFT' THEN RAISE EXCEPTION 'A competency assessment starts as a draft' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" IN ('PUBLISHED', 'CANCELLED') THEN
    RAISE EXCEPTION 'A published or cancelled competency assessment does not change' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['profileId', 'scaleVersionId', 'scaleLevels', 'raterUserId', 'status', 'overallComment', 'weightedSum', 'weightSum', 'finalScore', 'returnReason',
        'submittedAt', 'submittedBy', 'completedAt', 'completedBy', 'publishedAt', 'publishedBy', 'cancelledAt', 'cancelledBy', 'updatedAt'])
     <> (to_jsonb(OLD) - ARRAY['profileId', 'scaleVersionId', 'scaleLevels', 'raterUserId', 'status', 'overallComment', 'weightedSum', 'weightSum', 'finalScore', 'returnReason',
        'submittedAt', 'submittedBy', 'completedAt', 'completedBy', 'publishedAt', 'publishedBy', 'cancelledAt', 'cancelledBy', 'updatedAt']) THEN
    RAISE EXCEPTION 'The context of a competency assessment (employee, assignment, position, reference date, model) does not change' USING ERRCODE = '42501';
  END IF;
  IF OLD."status" NOT IN ('DRAFT', 'RETURNED') AND (NEW."profileId" <> OLD."profileId" OR NEW."scaleVersionId" <> OLD."scaleVersionId" OR NEW."scaleLevels" <> OLD."scaleLevels"
       OR NEW."raterUserId" IS DISTINCT FROM OLD."raterUserId" OR NEW."overallComment" IS DISTINCT FROM OLD."overallComment") THEN
    RAISE EXCEPTION 'A submitted competency assessment changes only after it is returned for correction' USING ERRCODE = '42501';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" IN ('DRAFT', 'RETURNED') AND NEW."status" IN ('SUBMITTED', 'CANCELLED'))
    OR (OLD."status" = 'SUBMITTED' AND NEW."status" IN ('COMPLETED', 'RETURNED'))
    OR (OLD."status" = 'COMPLETED' AND NEW."status" IN ('PUBLISHED', 'RETURNED'))) THEN
    RAISE EXCEPTION 'This status change of a competency assessment is not allowed' USING ERRCODE = '23514';
  END IF;
  IF (NEW."weightedSum" IS DISTINCT FROM OLD."weightedSum" OR NEW."weightSum" IS DISTINCT FROM OLD."weightSum" OR NEW."finalScore" IS DISTINCT FROM OLD."finalScore")
     AND NOT (OLD."status" IN ('DRAFT', 'RETURNED') AND NEW."status" = 'SUBMITTED') THEN
    RAISE EXCEPTION 'The score of a competency assessment is set only when it is submitted' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyAssessment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyAssessment" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_assessment_guard"();

-- the status of an assessment, read with a share lock (a submit and an answer save wait for each other)
CREATE FUNCTION "nexora_competency_assessment_open"(aid INTEGER) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  SELECT "status" INTO st FROM "CompetencyAssessment" WHERE "id" = aid FOR SHARE;
  RETURN st IN ('DRAFT', 'RETURNED');
END $$;

-- ── lines: copied once; replaced only by an approved profile update of an open assessment ─────────────────
CREATE FUNCTION "nexora_competency_assessment_item_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A line of a competency assessment is history and stays' USING ERRCODE = '42501'; END IF;
  IF NOT "nexora_competency_assessment_open"(NEW."assessmentId") THEN
    RAISE EXCEPTION 'A submitted competency assessment changes only after it is returned for correction' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF (SELECT "companyId" FROM "CompetencyAssessment" WHERE "id" = NEW."assessmentId") <> NEW."companyId" OR (SELECT "companyId" FROM "Competency" WHERE "id" = NEW."competencyId") <> NEW."companyId" THEN
      RAISE EXCEPTION 'A competency assessment line refers to records of one company only (another company)' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."supersededAt" IS NOT NULL OR (to_jsonb(NEW) - ARRAY['supersededAt', 'supersededBy']) <> (to_jsonb(OLD) - ARRAY['supersededAt', 'supersededBy']) THEN
    RAISE EXCEPTION 'A line of a competency assessment does not change (an approved profile update replaces it)' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyAssessmentItem_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyAssessmentItem" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_assessment_item_guard"();

-- ── answers: only while open; a level of the assessment's scale version; the author stays; ended = final ────
CREATE FUNCTION "nexora_competency_answer_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE it RECORD; sv INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A competency answer is history and stays' USING ERRCODE = '42501'; END IF;
  IF NOT "nexora_competency_assessment_open"(NEW."assessmentId") THEN
    RAISE EXCEPTION 'A submitted competency assessment changes only after it is returned for correction' USING ERRCODE = '42501';
  END IF;
  SELECT "assessmentId", "supersededAt", "companyId" INTO it FROM "CompetencyAssessmentItem" WHERE "id" = NEW."itemId";
  SELECT "scaleVersionId" INTO sv FROM "CompetencyAssessment" WHERE "id" = NEW."assessmentId";
  IF it."assessmentId" <> NEW."assessmentId" OR it."companyId" <> NEW."companyId" THEN
    RAISE EXCEPTION 'A competency answer belongs to a line of its own assessment' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "CompetencyScaleLevel" l WHERE l."id" = NEW."levelId" AND l."scaleVersionId" = sv AND l."score" = NEW."score") THEN
    RAISE EXCEPTION 'A competency answer is a level of the scale version of its assessment' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF it."supersededAt" IS NOT NULL OR NOT NEW."current" THEN RAISE EXCEPTION 'A competency answer is given to a current line' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NOT OLD."current" OR NEW."itemId" <> OLD."itemId" OR NEW."assessmentId" <> OLD."assessmentId" OR NEW."authorUserId" IS DISTINCT FROM OLD."authorUserId"
     OR NEW."authorName" <> OLD."authorName" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A competency answer keeps its author; an ended answer does not change' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyAnswer_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyAnswer" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_answer_guard"();

-- ── rater history and status history: appended; a rater assignment only ends ───────────────────────────────
CREATE FUNCTION "nexora_competency_rater_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The rater history of a competency assessment stays' USING ERRCODE = '42501'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF (SELECT "companyId" FROM "CompetencyAssessment" WHERE "id" = NEW."assessmentId") <> NEW."companyId" OR (SELECT "companyId" FROM "User" WHERE "id" = NEW."userId") IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'A rater of a competency assessment is a user of its company (another company)' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."endedAt" IS NOT NULL OR (to_jsonb(NEW) - ARRAY['endedAt', 'endedBy', 'answersDecision']) <> (to_jsonb(OLD) - ARRAY['endedAt', 'endedBy', 'answersDecision']) THEN
    RAISE EXCEPTION 'The rater history of a competency assessment stays' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyRaterAssignment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyRaterAssignment" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_rater_guard"();

CREATE FUNCTION "nexora_competency_event_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The status history of a competency assessment stays' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER "CompetencyAssessmentEvent_guard" BEFORE UPDATE OR DELETE ON "CompetencyAssessmentEvent" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_event_guard"();
