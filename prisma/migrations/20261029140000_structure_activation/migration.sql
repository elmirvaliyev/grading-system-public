-- Structure versions, step E (docs/11-structure-versions-plan.md, 2026-10-29): activating a structure draft.
--
-- The activation is ONE transaction (src/core/structure-activation.ts). It needs a few things the database refuses
-- everywhere else: a coded unit moved or re-coded, a draft code tied to its (new or continuing) position, a draft
-- structure code tied to its new unit, a transfer applied with its assignment. These are allowed ONLY while the
-- transaction holds the activation token: it writes a random token on the draft being activated and sets
-- nexora.structure_activation = '<version id>:<token>' for itself (set_config, transaction-local); the token is
-- cleared before the commit. A form, an import or a crafted request has no token, so the rules stay as they are.
--
-- Also: no two PRIMARY assignments of one employee overlap in days (a database rule from now on); a transfer is
-- APPLIED with the assignment it made (EmployeeAssignment.transferId, once); assessments of the active grading
-- period whose inputs moved with the structure are marked for review (never recalculated by the activation).

-- ── the activation token ───────────────────────────────────────────────────────────────────────────────
ALTER TABLE "StructureVersion" ADD COLUMN "activationToken" TEXT;
ALTER TABLE "StructureVersion" ADD CONSTRAINT "StructureVersion_token_check" CHECK ("activationToken" IS NULL OR "status" = 'DRAFT');

CREATE FUNCTION "structure_activation_ok"(company integer) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "StructureVersion" v
    WHERE v."companyId" = company AND v."status" = 'DRAFT' AND v."activationToken" IS NOT NULL
      AND coalesce(current_setting('nexora.structure_activation', true), '') = v."id"::text || ':' || v."activationToken")
$$;

-- a coded unit is moved or re-coded only by an activation
CREATE OR REPLACE FUNCTION "organisational_unit_coded_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."segmentCode" IS NOT NULL AND (NEW."segmentCode" IS DISTINCT FROM OLD."segmentCode" OR NEW."segmentId" IS DISTINCT FROM OLD."segmentId"
       OR NEW."parentId" IS DISTINCT FROM OLD."parentId" OR NEW."level" <> OLD."level" OR NEW."companyId" <> OLD."companyId") THEN
    IF NEW."companyId" = OLD."companyId" AND "structure_activation_ok"(NEW."companyId") THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'A coded organisational unit keeps its coding level, code and place: moving or recoding it is not available yet' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- a draft position code gets its position only in the activation (the position carries that code)
CREATE OR REPLACE FUNCTION "position_code_ledger_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c INTEGER; p TEXT; binding boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An issued position code stays in the history' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    binding := OLD."source" = 'DRAFT' AND OLD."positionId" IS NULL AND NEW."positionId" IS NOT NULL AND OLD."retiredAt" IS NULL AND "structure_activation_ok"(NEW."companyId");
    IF NEW."code" <> OLD."code" OR NEW."prefix" <> OLD."prefix" OR NEW."seq" <> OLD."seq" OR NEW."companyId" <> OLD."companyId"
       OR NEW."source" <> OLD."source" OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."issuedBy" <> OLD."issuedBy"
       OR NEW."importRunId" IS DISTINCT FROM OLD."importRunId" OR NEW."unitCode" IS DISTINCT FROM OLD."unitCode"
       OR (NEW."positionId" IS DISTINCT FROM OLD."positionId" AND NEW."positionId" IS NOT NULL AND NOT binding)
       OR (NEW."orgUnitId" IS DISTINCT FROM OLD."orgUnitId" AND NEW."orgUnitId" IS NOT NULL AND NOT binding)
       OR (OLD."retiredAt" IS NOT NULL AND (NEW."retiredAt" IS DISTINCT FROM OLD."retiredAt" OR NEW."retireReason" IS DISTINCT FROM OLD."retireReason"))
       OR NEW."structureVersionId" IS DISTINCT FROM OLD."structureVersionId"
       OR (NEW."positionVersionId" IS DISTINCT FROM OLD."positionVersionId" AND NEW."positionVersionId" IS NOT NULL) THEN
      RAISE EXCEPTION 'An issued position code stays in the history' USING ERRCODE = '42501';
    END IF;
    IF binding THEN
      SELECT "companyId", "pcode" INTO c, p FROM "Position" WHERE "id" = NEW."positionId";
      IF c IS DISTINCT FROM NEW."companyId" OR p IS DISTINCT FROM NEW."code" THEN
        RAISE EXCEPTION 'An issued position code must be the code of its position' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."positionId" IS NOT NULL THEN
    SELECT "companyId", "pcode" INTO c, p FROM "Position" WHERE "id" = NEW."positionId";
    IF c IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'A position code and its position must belong to one company' USING ERRCODE = '23514';
    END IF;
    IF p IS DISTINCT FROM NEW."code" THEN
      RAISE EXCEPTION 'An issued position code must be the code of its position' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."orgUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A position code and its organisational unit must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."source" = 'DRAFT' THEN
    IF NEW."positionId" IS NOT NULL OR (SELECT "status" FROM "StructureVersion" WHERE "id" = NEW."structureVersionId" AND "companyId" = NEW."companyId") IS DISTINCT FROM 'DRAFT'
       OR (NEW."positionVersionId" IS NOT NULL AND (SELECT "versionId" FROM "PositionVersion" WHERE "id" = NEW."positionVersionId") IS DISTINCT FROM NEW."structureVersionId") THEN
      RAISE EXCEPTION 'A draft position code belongs to a row of an open draft of the same company' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- a draft structure code gets its new unit only in the activation
CREATE OR REPLACE FUNCTION "unit_code_ledger_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE binding boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An issued structure code stays in the history' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    binding := OLD."structureVersionId" IS NOT NULL AND OLD."orgUnitId" IS NULL AND NEW."orgUnitId" IS NOT NULL AND "structure_activation_ok"(NEW."companyId");
    IF NEW."code" <> OLD."code" OR NEW."parentKey" <> OLD."parentKey" OR NEW."segmentId" <> OLD."segmentId" OR NEW."companyId" <> OLD."companyId"
       OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."issuedBy" <> OLD."issuedBy" OR NEW."draftId" IS DISTINCT FROM OLD."draftId"
       OR (NEW."unitCode" IS DISTINCT FROM OLD."unitCode" AND NOT binding) OR (NEW."orgUnitId" IS DISTINCT FROM OLD."orgUnitId" AND NEW."orgUnitId" IS NOT NULL AND NOT binding)
       OR NEW."structureVersionId" IS DISTINCT FROM OLD."structureVersionId"
       OR (NEW."unitVersionId" IS DISTINCT FROM OLD."unitVersionId" AND NEW."unitVersionId" IS NOT NULL) THEN
      RAISE EXCEPTION 'An issued structure code stays in the history' USING ERRCODE = '42501';
    END IF;
    IF binding AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'A structure code and its organisational unit must belong to one company' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (SELECT s."companyId" FROM "CodeSegment" g JOIN "CodeScheme" s ON s."id" = g."schemeId" WHERE g."id" = NEW."segmentId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A structure code and its coding level must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."orgUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A structure code and its organisational unit must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."structureVersionId" IS NOT NULL AND ((SELECT "status" FROM "StructureVersion" WHERE "id" = NEW."structureVersionId" AND "companyId" = NEW."companyId") IS DISTINCT FROM 'DRAFT'
     OR (NEW."unitVersionId" IS NOT NULL AND (SELECT "versionId" FROM "UnitVersion" WHERE "id" = NEW."unitVersionId") IS DISTINCT FROM NEW."structureVersionId")) THEN
    RAISE EXCEPTION 'A draft structure code belongs to a row of an open draft of the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- ── transfers: applied once, by the activation, with the assignment they made ─────────────────────────
ALTER TABLE "PositionTransfer" ADD COLUMN "appliedAt" TIMESTAMPTZ(3), ADD COLUMN "appliedAssignmentId" INTEGER;
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_appliedAssignmentId_fkey" FOREIGN KEY ("appliedAssignmentId") REFERENCES "EmployeeAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "PositionTransfer_appliedAssignmentId_key" ON "PositionTransfer"("appliedAssignmentId");
ALTER TABLE "PositionTransfer" DROP CONSTRAINT "PositionTransfer_values_check";
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_values_check" CHECK (
  "status" IN ('PLANNED', 'CANCELLED', 'APPLIED') AND length(btrim("reason")) > 0 AND "targetPcode" ~ '^[0-9]+$'
  AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  AND ("status" = 'CANCELLED' OR "targetRowId" IS NOT NULL)
  AND (("status" = 'APPLIED') = ("appliedAt" IS NOT NULL AND "appliedAssignmentId" IS NOT NULL)));
DROP INDEX "PositionTransfer_one_planned_key";
CREATE UNIQUE INDEX "PositionTransfer_one_planned_key" ON "PositionTransfer" ("versionId", "employeeId") WHERE "status" IN ('PLANNED', 'APPLIED');

CREATE OR REPLACE FUNCTION "position_transfer_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A planned transfer is cancelled, not deleted' USING ERRCODE = '42501';
  END IF;
  -- a cancelled transfer only loses its row link when the row leaves the draft (ON DELETE SET NULL)
  IF TG_OP = 'UPDATE' AND OLD."status" = 'CANCELLED' AND NEW."targetRowId" IS NULL AND OLD."targetRowId" IS NOT NULL
     AND NEW."status" = OLD."status" AND NEW."targetPcode" = OLD."targetPcode" AND NEW."reason" = OLD."reason" AND NEW."employeeId" = OLD."employeeId" THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD."status" IN ('CANCELLED', 'APPLIED') OR NEW."companyId" <> OLD."companyId" OR NEW."versionId" <> OLD."versionId" OR NEW."employeeId" <> OLD."employeeId" OR NEW."createdAt" <> OLD."createdAt") THEN
    RAISE EXCEPTION 'A transfer keeps its draft and employee; a cancelled or applied one does not change' USING ERRCODE = '42501';
  END IF;
  IF NEW."status" = 'APPLIED' AND NOT "structure_activation_ok"(NEW."companyId") THEN
    RAISE EXCEPTION 'A transfer is applied only by the activation of its structure version' USING ERRCODE = '42501';
  END IF;
  SELECT "status", "companyId" INTO v FROM "StructureVersion" WHERE "id" = NEW."versionId" FOR SHARE;
  IF v."status" IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Transfers are prepared in an open draft only' USING ERRCODE = '42501';
  END IF;
  IF v."companyId" <> NEW."companyId"
     OR (SELECT "companyId" FROM "Employee" WHERE "id" = NEW."employeeId") IS DISTINCT FROM NEW."companyId"
     OR (NEW."targetRowId" IS NOT NULL AND (SELECT "companyId" FROM "PositionVersion" WHERE "id" = NEW."targetRowId") IS DISTINCT FROM NEW."companyId")
     OR (NEW."fromAssignmentId" IS NOT NULL AND (SELECT "companyId" FROM "EmployeeAssignment" WHERE "id" = NEW."fromAssignmentId") IS DISTINCT FROM NEW."companyId") THEN
    RAISE EXCEPTION 'A transfer joins an employee, a draft and its position of one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."targetRowId" IS NOT NULL AND (SELECT "versionId" FROM "PositionVersion" WHERE "id" = NEW."targetRowId") <> NEW."versionId" THEN
    RAISE EXCEPTION 'A transfer targets a position of its own draft' USING ERRCODE = '23514';
  END IF;
  IF NEW."fromAssignmentId" IS NOT NULL AND (SELECT "employeeId" FROM "EmployeeAssignment" WHERE "id" = NEW."fromAssignmentId") <> NEW."employeeId" THEN
    RAISE EXCEPTION 'The current assignment of a transfer is the employee''s own' USING ERRCODE = '23514';
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;

-- ── assignments: the transfer that made one (once); no overlapping primary assignments ────────────────
-- existing data first: an overlap is reported and stops the migration (nothing is corrected silently)
DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM "EmployeeAssignment" a JOIN "EmployeeAssignment" b
    ON a."employeeId" = b."employeeId" AND a."id" < b."id" AND a."isPrimary" AND b."isPrimary"
   AND daterange((a."startDate" AT TIME ZONE 'UTC')::date, (a."endDate" AT TIME ZONE 'UTC')::date, '[]') && daterange((b."startDate" AT TIME ZONE 'UTC')::date, (b."endDate" AT TIME ZONE 'UTC')::date, '[]');
  IF n > 0 THEN
    RAISE EXCEPTION 'Migration stopped: % pair(s) of primary assignments overlap in days. List them with scripts/assignment-overlaps.ts and correct them first.', n;
  END IF;
END $$;

ALTER TABLE "EmployeeAssignment" ADD COLUMN "transferId" INTEGER;
ALTER TABLE "EmployeeAssignment" ADD CONSTRAINT "EmployeeAssignment_transferId_fkey" FOREIGN KEY ("transferId") REFERENCES "PositionTransfer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE UNIQUE INDEX "EmployeeAssignment_transferId_key" ON "EmployeeAssignment"("transferId");

-- days are UTC calendar days (assignments are stored at 00:00 UTC); an open end is "until further notice"
CREATE FUNCTION "employee_assignment_overlap_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."transferId" IS DISTINCT FROM OLD."transferId" THEN
    RAISE EXCEPTION 'The transfer of an assignment does not change' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'INSERT' AND NEW."transferId" IS NOT NULL AND NOT "structure_activation_ok"(NEW."companyId") THEN
    RAISE EXCEPTION 'An assignment of a transfer is made only by the activation of its structure version' USING ERRCODE = '42501';
  END IF;
  IF NOT NEW."isPrimary" THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('primary-assignment:' || NEW."employeeId"));
  IF EXISTS (SELECT 1 FROM "EmployeeAssignment" a WHERE a."employeeId" = NEW."employeeId" AND a."id" <> NEW."id" AND a."isPrimary"
             AND daterange((a."startDate" AT TIME ZONE 'UTC')::date, (a."endDate" AT TIME ZONE 'UTC')::date, '[]')
              && daterange((NEW."startDate" AT TIME ZONE 'UTC')::date, (NEW."endDate" AT TIME ZONE 'UTC')::date, '[]')) THEN
    RAISE EXCEPTION 'The employee already has a primary assignment on some of these days' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EmployeeAssignment_overlap_guard" BEFORE INSERT OR UPDATE OF "startDate", "endDate", "isPrimary", "employeeId", "transferId" ON "EmployeeAssignment"
  FOR EACH ROW EXECUTE FUNCTION "employee_assignment_overlap_guard"();

-- ── assessments of the active period whose inputs moved with the structure ────────────────────────────
ALTER TABLE "Assessment" ADD COLUMN "reviewReason" TEXT, ADD COLUMN "reviewMarkedAt" TIMESTAMPTZ(3);
