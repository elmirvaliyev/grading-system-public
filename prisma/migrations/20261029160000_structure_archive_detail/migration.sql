-- Structure archive, step F (docs/11-structure-versions-plan.md §2.8). Additive only: no existing row changes.
-- A frozen version kept its units and positions (step A/E) but not what it had from elsewhere: the names of the
-- unit types and coding levels (lookups), the curation heads and KK, and the assignments as they were recorded.
-- Without these the archive would have to read today's lookups, curation and assignments in their place — and the
-- activation lets the assignment of an employee who stays follow a moved position (its earlier unit would be lost).
-- From now on the freeze keeps all three; a version frozen before keeps "frozenDetail = false" and the archive
-- says that these details were not kept (they are never filled in from today's data).

-- AlterTable
ALTER TABLE "StructureVersion" ADD COLUMN     "frozenDetail" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "UnitVersion" ADD COLUMN     "frozenHeadId" INTEGER,
ADD COLUMN     "frozenKk" TEXT,
ADD COLUMN     "segmentNameAz" TEXT,
ADD COLUMN     "segmentNameEn" TEXT,
ADD COLUMN     "typeNameAz" TEXT,
ADD COLUMN     "typeNameEn" TEXT;

-- CreateTable
CREATE TABLE "AssignmentVersion" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "versionId" INTEGER NOT NULL,
    "assignmentId" INTEGER NOT NULL,
    "employeeId" INTEGER NOT NULL,
    "positionId" INTEGER NOT NULL,
    "orgUnitId" INTEGER NOT NULL,
    "positionRowId" INTEGER,
    "unitRowId" INTEGER,
    "startDate" TIMESTAMPTZ(3) NOT NULL,
    "endDate" TIMESTAMPTZ(3),
    "isPrimary" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssignmentVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssignmentVersion_versionId_positionRowId_idx" ON "AssignmentVersion"("versionId", "positionRowId");

-- CreateIndex
CREATE INDEX "AssignmentVersion_versionId_employeeId_idx" ON "AssignmentVersion"("versionId", "employeeId");

-- CreateIndex
CREATE INDEX "AssignmentVersion_assignmentId_idx" ON "AssignmentVersion"("assignmentId");

-- CreateIndex
CREATE INDEX "AssignmentVersion_employeeId_idx" ON "AssignmentVersion"("employeeId");

-- CreateIndex
CREATE INDEX "AssignmentVersion_positionId_idx" ON "AssignmentVersion"("positionId");

-- CreateIndex
CREATE INDEX "AssignmentVersion_orgUnitId_idx" ON "AssignmentVersion"("orgUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "AssignmentVersion_versionId_assignmentId_key" ON "AssignmentVersion"("versionId", "assignmentId");

-- CreateIndex
CREATE INDEX "UnitVersion_frozenHeadId_idx" ON "UnitVersion"("frozenHeadId");

-- AddForeignKey
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_frozenHeadId_fkey" FOREIGN KEY ("frozenHeadId") REFERENCES "CurationHead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "EmployeeAssignment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_positionRowId_fkey" FOREIGN KEY ("positionRowId") REFERENCES "PositionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentVersion" ADD CONSTRAINT "AssignmentVersion_unitRowId_fkey" FOREIGN KEY ("unitRowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── what only the freeze writes ──────────────────────────────────────────────────────────────────────────
-- "frozenDetail" turns true once, together with the freeze of an active version (nexora.structure_freeze)
CREATE FUNCTION "structure_version_detail_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."frozenDetail" THEN RAISE EXCEPTION 'A structure version starts without frozen details' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."frozenDetail" IS DISTINCT FROM OLD."frozenDetail" AND NOT (
       OLD."status" = 'ACTIVE' AND NOT OLD."frozenDetail" AND NEW."frozenDetail"
       AND coalesce(current_setting('nexora.structure_freeze', true), '') = OLD."id"::text) THEN
    RAISE EXCEPTION 'The frozen details of a structure version are written once, by the freeze' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "StructureVersion_detail_guard" BEFORE INSERT OR UPDATE ON "StructureVersion"
  FOR EACH ROW EXECUTE FUNCTION "structure_version_detail_guard"();

-- the frozen names, KK and head of a unit row: written only while its version is frozen; a head of the same company
CREATE FUNCTION "unit_version_frozen_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'INSERT' AND num_nonnulls(NEW."typeNameAz", NEW."typeNameEn", NEW."segmentNameAz", NEW."segmentNameEn", NEW."frozenKk", NEW."frozenHeadId") > 0)
     OR (TG_OP = 'UPDATE' AND (NEW."typeNameAz", NEW."typeNameEn", NEW."segmentNameAz", NEW."segmentNameEn", NEW."frozenKk", NEW."frozenHeadId")
                              IS DISTINCT FROM (OLD."typeNameAz", OLD."typeNameEn", OLD."segmentNameAz", OLD."segmentNameEn", OLD."frozenKk", OLD."frozenHeadId")) THEN
    IF coalesce(current_setting('nexora.structure_freeze', true), '') <> NEW."versionId"::text THEN
      RAISE EXCEPTION 'The frozen names and curation of a unit version are written only by the freeze' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF NEW."frozenHeadId" IS NOT NULL AND (SELECT "companyId" FROM "CurationHead" WHERE "id" = NEW."frozenHeadId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A unit version refers to a curation head of its own company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "UnitVersion_frozen_guard" BEFORE INSERT OR UPDATE ON "UnitVersion"
  FOR EACH ROW EXECUTE FUNCTION "unit_version_frozen_guard"();

-- frozen assignments: the general rule of version rows (same company, never changed in an archived version) …
CREATE TRIGGER "AssignmentVersion_row_guard" BEFORE INSERT OR UPDATE OR DELETE ON "AssignmentVersion"
  FOR EACH ROW EXECUTE FUNCTION "structure_version_row_guard"();
-- … and their own: written only by the freeze (never into a draft), a copy of one assignment of the same company,
-- pointing to rows of the same version
CREATE FUNCTION "assignment_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE a record;
BEGIN
  IF coalesce(current_setting('nexora.structure_freeze', true), '') <> NEW."versionId"::text THEN
    RAISE EXCEPTION 'Frozen assignments are written only when their structure version is frozen' USING ERRCODE = '42501';
  END IF;
  SELECT "companyId", "employeeId" INTO a FROM "EmployeeAssignment" WHERE "id" = NEW."assignmentId";
  IF a."companyId" IS DISTINCT FROM NEW."companyId" OR a."employeeId" IS DISTINCT FROM NEW."employeeId"
     OR (SELECT "companyId" FROM "Position" WHERE "id" = NEW."positionId") IS DISTINCT FROM NEW."companyId"
     OR (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A frozen assignment copies an assignment of the company of its version' USING ERRCODE = '23514';
  END IF;
  IF NOT "structure_row_same_version"(NEW."positionRowId", 'PositionVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."unitRowId", 'UnitVersion', NEW."versionId") THEN
    RAISE EXCEPTION 'A frozen assignment refers to rows of its own structure version only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "AssignmentVersion_guard" BEFORE INSERT OR UPDATE ON "AssignmentVersion"
  FOR EACH ROW EXECUTE FUNCTION "assignment_version_guard"();
