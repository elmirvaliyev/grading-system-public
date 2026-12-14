-- Integrity rules that the Prisma schema cannot express. They protect the STRUCTURE of the data only;
-- business rules (grading, permissions, licences, workflows) stay in the application.
-- Every object here is listed in docs/06-core-platform-implementation-report.md.

-- ── value ranges and date order ─────────────────────────────────────────────────────────────────
ALTER TABLE "Company" ADD CONSTRAINT "Company_status_check" CHECK ("status" IN ('ACTIVE', 'SUSPENDED'));
ALTER TABLE "Company" ADD CONSTRAINT "Company_licensedUsers_check" CHECK ("licensedUsers" >= 0);
ALTER TABLE "Company" ADD CONSTRAINT "Company_period_check" CHECK ("expiryDate" IS NULL OR "startDate" IS NULL OR "expiryDate" >= "startDate");

ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_level_check" CHECK ("level" BETWEEN 1 AND 3);
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_not_own_parent" CHECK ("parentId" IS NULL OR "parentId" <> "id");
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_validity_check" CHECK ("validTo" IS NULL OR "validFrom" IS NULL OR "validTo" >= "validFrom");

ALTER TABLE "Position" ADD CONSTRAINT "Position_headcount_check" CHECK ("headcount" >= 0 AND ("approvedHeadcount" IS NULL OR "approvedHeadcount" >= 0));
ALTER TABLE "Position" ADD CONSTRAINT "Position_not_own_manager" CHECK ("reportsToId" IS NULL OR "reportsToId" <> "id");
ALTER TABLE "Position" ADD CONSTRAINT "Position_validity_check" CHECK ("validTo" IS NULL OR "validFrom" IS NULL OR "validTo" >= "validFrom");

ALTER TABLE "Employee" ADD CONSTRAINT "Employee_termination_check" CHECK ("terminationDate" IS NULL OR "hireDate" IS NULL OR "terminationDate" >= "hireDate");
ALTER TABLE "EmployeeAssignment" ADD CONSTRAINT "EmployeeAssignment_status_check" CHECK ("status" IN ('ACTIVE', 'ENDED'));
ALTER TABLE "EmployeeAssignment" ADD CONSTRAINT "EmployeeAssignment_dates_check" CHECK ("endDate" IS NULL OR "endDate" >= "startDate");

ALTER TABLE "ModelVersion" ADD CONSTRAINT "ModelVersion_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED'));
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_status_check" CHECK ("status" IN ('PREVIEW', 'COMPLETED', 'FAILED', 'CANCELLED'));
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_mode_check" CHECK ("mode" IN ('SKIP', 'UPDATE', 'UPDATE_ONLY', 'CREATE_ONLY'));
ALTER TABLE "ImportJob" ADD CONSTRAINT "ImportJob_counts_check" CHECK ("rowsRead" >= 0 AND "rowsCreated" >= 0 AND "rowsUpdated" >= 0 AND "rowsSkipped" >= 0 AND "rowsFailed" >= 0);
ALTER TABLE "ImportRowError" ADD CONSTRAINT "ImportRowError_level_check" CHECK ("level" IN ('error', 'warning'));
ALTER TABLE "PermissionGrant" ADD CONSTRAINT "PermissionGrant_subjectType_check" CHECK ("subjectType" IN ('ROLE', 'USER'));
ALTER TABLE "PermissionGrant" ADD CONSTRAINT "PermissionGrant_action_check" CHECK ("action" IN ('VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT', 'APPROVE'));
ALTER TABLE "User" ADD CONSTRAINT "User_owner_has_no_company" CHECK (NOT "platformOwner" OR "companyId" IS NULL);

-- ── partial unique indexes ──────────────────────────────────────────────────────────────────────
-- one active grading model per company
CREATE UNIQUE INDEX "ModelVersion_one_active_per_company" ON "ModelVersion" ("companyId") WHERE "status" = 'ACTIVE';
-- one current primary assignment per employee (a new one ends the previous one first)
CREATE UNIQUE INDEX "EmployeeAssignment_one_current_primary" ON "EmployeeAssignment" ("employeeId") WHERE "isPrimary" AND "status" = 'ACTIVE';

-- ── organisational hierarchy: no cycles, no parent in another company ─────────────────────────────
CREATE FUNCTION nexora_org_unit_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_company integer;
BEGIN
  IF NEW."parentId" IS NULL THEN RETURN NEW; END IF;
  SELECT "companyId" INTO parent_company FROM "OrganisationalUnit" WHERE "id" = NEW."parentId";
  IF parent_company IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'Organisational unit % cannot have a parent unit of another company', NEW."id" USING ERRCODE = '23514';
  END IF;
  IF EXISTS (
    WITH RECURSIVE up AS (
      SELECT "id", "parentId", 1 AS depth FROM "OrganisationalUnit" WHERE "id" = NEW."parentId"
      UNION ALL
      SELECT u."id", u."parentId", up.depth + 1 FROM "OrganisationalUnit" u JOIN up ON u."id" = up."parentId" WHERE up.depth < 1000
    ) SELECT 1 FROM up WHERE up."id" = NEW."id"
  ) THEN
    RAISE EXCEPTION 'Organisational unit % cannot be placed below itself (circular hierarchy)', NEW."id" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OrganisationalUnit_hierarchy_guard" BEFORE INSERT OR UPDATE OF "parentId", "companyId" ON "OrganisationalUnit"
  FOR EACH ROW EXECUTE FUNCTION nexora_org_unit_guard();

-- ── positions: unit and reporting line in the same company, no circular reporting line ────────────
CREATE FUNCTION nexora_position_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."orgUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'Position % cannot belong to a unit of another company', NEW."pcode" USING ERRCODE = '23514';
  END IF;
  IF NEW."reportsToId" IS NOT NULL THEN
    IF (SELECT "companyId" FROM "Position" WHERE "id" = NEW."reportsToId") IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'Position % cannot report to a position of another company', NEW."pcode" USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      WITH RECURSIVE up AS (
        SELECT "id", "reportsToId", 1 AS depth FROM "Position" WHERE "id" = NEW."reportsToId"
        UNION ALL
        SELECT p."id", p."reportsToId", up.depth + 1 FROM "Position" p JOIN up ON p."id" = up."reportsToId" WHERE up.depth < 1000
      ) SELECT 1 FROM up WHERE up."id" = NEW."id"
    ) THEN
      RAISE EXCEPTION 'Position % cannot report to itself through its reporting line (circular)', NEW."pcode" USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Position_integrity_guard" BEFORE INSERT OR UPDATE OF "orgUnitId", "reportsToId", "companyId" ON "Position"
  FOR EACH ROW EXECUTE FUNCTION nexora_position_guard();

-- ── assignments: employee, position and unit of the same company ──────────────────────────────────
CREATE FUNCTION nexora_assignment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "companyId" FROM "Employee" WHERE "id" = NEW."employeeId") IS DISTINCT FROM NEW."companyId"
     OR (SELECT "companyId" FROM "Position" WHERE "id" = NEW."positionId") IS DISTINCT FROM NEW."companyId"
     OR (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'An assignment must link an employee, a position and a unit of one company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "EmployeeAssignment_company_guard" BEFORE INSERT OR UPDATE OF "employeeId", "positionId", "orgUnitId", "companyId" ON "EmployeeAssignment"
  FOR EACH ROW EXECUTE FUNCTION nexora_assignment_guard();
