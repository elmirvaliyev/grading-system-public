-- Structure versions, step D (docs/11-structure-versions-plan.md, 2026-10-29): planned moves of employees to the
-- positions of a structure DRAFT. A transfer is only a plan: no EmployeeAssignment, no employee record and nothing
-- of the active structure changes here (that is the activation, step E).
--   one PLANNED transfer per employee and draft (a corrected file updates it, never adds a second one);
--   it remembers what it was checked against: the employee's current primary assignment (or none), the target
--   row's code and a fingerprint of its path / activity / headcount, and the day it takes effect (= the draft's
--   effective date) — the preview tells when any of it changed since;
--   a cancelled transfer stays (history); transfers are never deleted.

CREATE TABLE "PositionTransfer" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "versionId" INTEGER NOT NULL,
    "employeeId" INTEGER NOT NULL,
    "fromAssignmentId" INTEGER,
    "fromStamp" TEXT NOT NULL,
    "targetRowId" INTEGER,
    "targetPcode" TEXT NOT NULL,
    "targetStamp" TEXT NOT NULL,
    "effectiveDate" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PLANNED',
    "importRunId" INTEGER,
    "rowNo" INTEGER,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelledBy" TEXT,
    "cancelledAt" TIMESTAMPTZ(3),
    CONSTRAINT "PositionTransfer_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PositionTransfer_versionId_status_idx" ON "PositionTransfer"("versionId", "status");
CREATE INDEX "PositionTransfer_employeeId_idx" ON "PositionTransfer"("employeeId");
CREATE INDEX "PositionTransfer_targetRowId_idx" ON "PositionTransfer"("targetRowId");
-- one planned move per employee in a draft
CREATE UNIQUE INDEX "PositionTransfer_one_planned_key" ON "PositionTransfer" ("versionId", "employeeId") WHERE "status" = 'PLANNED';

ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_fromAssignmentId_fkey" FOREIGN KEY ("fromAssignmentId") REFERENCES "EmployeeAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_targetRowId_fkey" FOREIGN KEY ("targetRowId") REFERENCES "PositionVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_importRunId_fkey" FOREIGN KEY ("importRunId") REFERENCES "ImportJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PositionTransfer" ADD CONSTRAINT "PositionTransfer_values_check" CHECK (
  "status" IN ('PLANNED', 'CANCELLED') AND length(btrim("reason")) > 0 AND "targetPcode" ~ '^[0-9]+$'
  AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  -- a planned transfer has its target; a cancelled one keeps the code it had (the row may leave the draft)
  AND ("status" = 'CANCELLED' OR "targetRowId" IS NOT NULL));

-- the employee, the draft, its row and the current assignment are of one company; only an open draft takes changes;
-- a cancelled transfer does not change again
CREATE FUNCTION "position_transfer_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF TG_OP = 'UPDATE' AND (OLD."status" = 'CANCELLED' OR NEW."companyId" <> OLD."companyId" OR NEW."versionId" <> OLD."versionId" OR NEW."employeeId" <> OLD."employeeId" OR NEW."createdAt" <> OLD."createdAt") THEN
    RAISE EXCEPTION 'A transfer keeps its draft and employee; a cancelled one does not change' USING ERRCODE = '42501';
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
CREATE TRIGGER "PositionTransfer_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PositionTransfer" FOR EACH ROW EXECUTE FUNCTION "position_transfer_guard"();
