-- Competency periods, stage G3.1 (docs/12-position-competencies-plan.md §7, 2026-11-02): closing and archiving.
-- A period moves DRAFT → ACTIVE → CLOSED → ARCHIVED, never back. It closes only when no assessment is open (draft,
-- submitted or returned): nothing is completed with 0 or cancelled silently. The assessments already are the snapshot
-- of the period (G2); closing adds only what the snapshot lacks and can still be renamed (closeSummary: model and
-- scale names, display rule, counts). From then on nothing of the period changes — assessments, lines, answers, raters,
-- status history — except, in a CLOSED period, the explicit publication of a completed assessment (user decision
-- 2026-11-02); an ARCHIVED period is frozen entirely. Every write reads its period with FOR SHARE, so a save, submit or
-- review racing the close either finishes first and is counted, or waits and is refused. No rows are written here.

ALTER TABLE "CompetencyPeriod" ADD COLUMN "closedAt" TIMESTAMPTZ(3), ADD COLUMN "closedBy" TEXT, ADD COLUMN "closeSummary" TEXT,
  ADD COLUMN "archivedAt" TIMESTAMPTZ(3), ADD COLUMN "archivedBy" TEXT, ADD COLUMN "archiveSummary" TEXT;

-- the status of a period, read with a share lock (a write of its assessments and the close wait for each other)
CREATE FUNCTION "nexora_competency_period_status"(pid INTEGER) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  SELECT "status" INTO st FROM "CompetencyPeriod" WHERE "id" = pid FOR SHARE;
  RETURN st;
END $$;
CREATE FUNCTION "nexora_competency_period_open_for"(aid INTEGER) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  RETURN "nexora_competency_period_status"((SELECT "periodId" FROM "CompetencyAssessment" WHERE "id" = aid)) = 'ACTIVE';
END $$;

-- ── periods ────────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "nexora_competency_period_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
    IF NEW."closedAt" IS NOT NULL OR NEW."closedBy" IS NOT NULL OR NEW."closeSummary" IS NOT NULL OR NEW."archivedAt" IS NOT NULL OR NEW."archivedBy" IS NOT NULL OR NEW."archiveSummary" IS NOT NULL THEN
      RAISE EXCEPTION 'A competency period starts without a close' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."companyId" <> OLD."companyId" THEN RAISE EXCEPTION 'A competency period keeps its company' USING ERRCODE = '23514'; END IF;

  -- a closed period only moves on to the archive (with who and when); an archived one never changes
  IF OLD."status" IN ('CLOSED', 'ARCHIVED') THEN
    IF NOT (OLD."status" = 'CLOSED' AND NEW."status" = 'ARCHIVED' AND NEW."archivedAt" IS NOT NULL AND coalesce(btrim(NEW."archivedBy"), '') <> '' AND NEW."archiveSummary" IS NOT NULL
            AND (to_jsonb(NEW) - ARRAY['status', 'archivedAt', 'archivedBy', 'archiveSummary', 'updatedAt']) = (to_jsonb(OLD) - ARRAY['status', 'archivedAt', 'archivedBy', 'archiveSummary', 'updatedAt'])) THEN
      RAISE EXCEPTION 'A closed or archived competency period does not change' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."status" <> 'DRAFT' AND (NEW."modelVersionId" <> OLD."modelVersionId" OR NEW."referenceDate" <> OLD."referenceDate"
       OR NEW."startDate" <> OLD."startDate" OR NEW."endDate" <> OLD."endDate") THEN
    RAISE EXCEPTION 'An active competency period keeps its model version, dates and reference date' USING ERRCODE = '42501';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT ((OLD."status" = 'DRAFT' AND NEW."status" = 'ACTIVE') OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'CLOSED')) THEN
    RAISE EXCEPTION 'This status change of a competency period is not allowed' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'CLOSED' THEN
    IF NEW."closedAt" IS NULL OR coalesce(btrim(NEW."closedBy"), '') = '' OR NEW."closeSummary" IS NULL OR NEW."archivedAt" IS NOT NULL OR NEW."archivedBy" IS NOT NULL OR NEW."archiveSummary" IS NOT NULL THEN
      RAISE EXCEPTION 'A competency period is closed with who, when and its close summary' USING ERRCODE = '23514';
    END IF;
    -- nothing is completed with 0 or cancelled silently: every assessment is completed, published or cancelled first
    IF EXISTS (SELECT 1 FROM "CompetencyAssessment" WHERE "periodId" = NEW."id" AND "status" IN ('DRAFT', 'SUBMITTED', 'RETURNED')) THEN
      RAISE EXCEPTION 'A competency period with open assessments (draft, submitted or returned) is not closed' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."closedAt" IS NOT NULL OR NEW."closedBy" IS NOT NULL OR NEW."closeSummary" IS NOT NULL OR NEW."archivedAt" IS NOT NULL OR NEW."archivedBy" IS NOT NULL OR NEW."archiveSummary" IS NOT NULL THEN
    RAISE EXCEPTION 'The close of a competency period is written only when it closes' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" = 'ACTIVE' AND OLD."status" = 'DRAFT' AND v."status" = 'DRAFT' THEN
    RAISE EXCEPTION 'A competency period is activated with an active model version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ── assessments: written only while the period is active; in a closed period only the publication ────────────
CREATE OR REPLACE FUNCTION "nexora_competency_assessment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD; a RECORD; st TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A competency assessment is history and stays (it is cancelled, not deleted)' USING ERRCODE = '42501'; END IF;
  IF NEW."raterUserId" IS NOT NULL AND (SELECT "companyId" FROM "User" WHERE "id" = NEW."raterUserId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'The rater of a competency assessment is a user of its company (another company)' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT "companyId", "status", "modelVersionId" INTO p FROM "CompetencyPeriod" WHERE "id" = NEW."periodId" FOR SHARE;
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
  st := "nexora_competency_period_status"(OLD."periodId");
  IF st <> 'ACTIVE' AND NOT (st = 'CLOSED' AND OLD."status" = 'COMPLETED' AND NEW."status" = 'PUBLISHED' AND NEW."publishedAt" IS NOT NULL AND coalesce(btrim(NEW."publishedBy"), '') <> ''
       AND (to_jsonb(NEW) - ARRAY['status', 'publishedAt', 'publishedBy', 'updatedAt']) = (to_jsonb(OLD) - ARRAY['status', 'publishedAt', 'publishedBy', 'updatedAt'])) THEN
    RAISE EXCEPTION 'An assessment of a closed or archived competency period does not change' USING ERRCODE = '42501';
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

-- ── lines and answers: only while the period is active (then the open-assessment rule of G2) ─────────────────
CREATE OR REPLACE FUNCTION "nexora_competency_assessment_item_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A line of a competency assessment is history and stays' USING ERRCODE = '42501'; END IF;
  IF NOT "nexora_competency_period_open_for"(NEW."assessmentId") THEN
    RAISE EXCEPTION 'An assessment of a closed or archived competency period does not change' USING ERRCODE = '42501';
  END IF;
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

CREATE OR REPLACE FUNCTION "nexora_competency_answer_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE it RECORD; sv INTEGER;
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A competency answer is history and stays' USING ERRCODE = '42501'; END IF;
  IF NOT "nexora_competency_period_open_for"(NEW."assessmentId") THEN
    RAISE EXCEPTION 'An assessment of a closed or archived competency period does not change' USING ERRCODE = '42501';
  END IF;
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

-- ── rater history: only while the period is active ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "nexora_competency_rater_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'The rater history of a competency assessment stays' USING ERRCODE = '42501'; END IF;
  IF NOT "nexora_competency_period_open_for"(NEW."assessmentId") THEN
    RAISE EXCEPTION 'An assessment of a closed or archived competency period does not change' USING ERRCODE = '42501';
  END IF;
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

-- ── status history: appended while the period is active; in a closed period only the publication ───────────
CREATE FUNCTION "nexora_competency_event_insert_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st TEXT;
BEGIN
  st := "nexora_competency_period_status"((SELECT "periodId" FROM "CompetencyAssessment" WHERE "id" = NEW."assessmentId"));
  IF st = 'ACTIVE' OR (st = 'CLOSED' AND NEW."fromStatus" = 'COMPLETED' AND NEW."toStatus" = 'PUBLISHED') THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'An assessment of a closed or archived competency period does not change' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER "CompetencyAssessmentEvent_insert_guard" BEFORE INSERT ON "CompetencyAssessmentEvent" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_event_insert_guard"();
