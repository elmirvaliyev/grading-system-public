-- Roadmap B4.4 (decision of 2026-10-27): a curation head is a PERSON with an own, fixed KK code; units are
-- given to a head for a date range, apart from the official tree (parentId does not change).
-- ADDITIVE: three new tables and guards. The earlier position-based model (Curation, the planned curations
-- of a draft, a unit on the KK level) is NOT deleted — it had no rows when this was written — but takes no
-- new rows any more, so there is one curation source only.

-- CreateTable
CREATE TABLE "CurationHead" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "employeeId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deactivatedAt" TIMESTAMPTZ(3),
    "deactivatedBy" TEXT,

    CONSTRAINT "CurationHead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CurationCodeCounter" (
    "companyId" INTEGER NOT NULL,
    "lastCode" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CurationCodeCounter_pkey" PRIMARY KEY ("companyId")
);

-- CreateTable
CREATE TABLE "CurationAssignment" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "orgUnitId" INTEGER NOT NULL,
    "headId" INTEGER NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "reason" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedBy" TEXT,
    "endedAt" TIMESTAMPTZ(3),
    "endReason" TEXT,

    CONSTRAINT "CurationAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CurationHead_companyId_employeeId_idx" ON "CurationHead"("companyId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "CurationHead_companyId_code_key" ON "CurationHead"("companyId", "code");

-- CreateIndex
CREATE INDEX "CurationAssignment_orgUnitId_validFrom_idx" ON "CurationAssignment"("orgUnitId", "validFrom");

-- CreateIndex
CREATE INDEX "CurationAssignment_headId_idx" ON "CurationAssignment"("headId");

-- AddForeignKey
ALTER TABLE "CurationHead" ADD CONSTRAINT "CurationHead_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurationHead" ADD CONSTRAINT "CurationHead_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurationCodeCounter" ADD CONSTRAINT "CurationCodeCounter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurationAssignment" ADD CONSTRAINT "CurationAssignment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurationAssignment" ADD CONSTRAINT "CurationAssignment_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurationAssignment" ADD CONSTRAINT "CurationAssignment_headId_fkey" FOREIGN KEY ("headId") REFERENCES "CurationHead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Values
ALTER TABLE "CurationHead" ADD CONSTRAINT "CurationHead_code_check" CHECK ("code" ~ '^[0-9]{2}$' AND "code" <> '00');
CREATE UNIQUE INDEX "CurationHead_active_employee_key" ON "CurationHead" ("companyId", "employeeId") WHERE "active";
ALTER TABLE "CurationCodeCounter" ADD CONSTRAINT "CurationCodeCounter_values_check" CHECK ("lastCode" BETWEEN 0 AND 99);
ALTER TABLE "CurationAssignment" ADD CONSTRAINT "CurationAssignment_values_check" CHECK (("validTo" IS NULL OR "validTo" >= "validFrom") AND length(btrim("reason")) > 0);

-- A head: never deleted; person, company and code never change; the person belongs to the company.
CREATE FUNCTION "curation_head_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A curation head stays in the history: deactivate it instead' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."code" <> OLD."code" OR NEW."employeeId" <> OLD."employeeId" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'A curation head keeps its person and its KK code' USING ERRCODE = '23514';
  END IF;
  IF (SELECT "companyId" FROM "Employee" WHERE "id" = NEW."employeeId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A curation head and the employee must belong to one company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CurationHead_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CurationHead" FOR EACH ROW EXECUTE FUNCTION "curation_head_guard"();

CREATE FUNCTION "curation_code_counter_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A KK code counter cannot be removed' USING ERRCODE = '42501'; END IF;
  IF NEW."lastCode" < OLD."lastCode" THEN RAISE EXCEPTION 'A KK code counter only counts up' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CurationCodeCounter_guard" BEFORE UPDATE OR DELETE ON "CurationCodeCounter" FOR EACH ROW EXECUTE FUNCTION "curation_code_counter_guard"();

-- An assignment: one company; an active head; no overlap for one unit; what lies before today stays as
-- it was (an assignment that has started is ended, not removed or moved back).
CREATE FUNCTION "curation_assignment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r RECORD;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."validFrom" <= current_date THEN
      RAISE EXCEPTION 'A curation assignment that has started stays in the history: end it instead' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."orgUnitId" <> OLD."orgUnitId" OR NEW."headId" <> OLD."headId" OR NEW."companyId" <> OLD."companyId" OR NEW."reason" <> OLD."reason"
       OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt"
       OR (NEW."validFrom" <> OLD."validFrom" AND (OLD."validFrom" <= current_date OR NEW."validFrom" <= current_date))
       OR (NEW."validTo" IS DISTINCT FROM OLD."validTo" AND ((OLD."validTo" IS NOT NULL AND OLD."validTo" < current_date) OR (NEW."validTo" IS NOT NULL AND NEW."validTo" < current_date - 1))) THEN
      RAISE EXCEPTION 'A curation assignment keeps its unit, head and past dates: only an open or future end can be set' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT u."companyId" AS uc, h."companyId" AS hc, h."active" AS ha INTO r FROM "OrganisationalUnit" u, "CurationHead" h WHERE u."id" = NEW."orgUnitId" AND h."id" = NEW."headId";
  IF r.uc IS DISTINCT FROM NEW."companyId" OR r.hc IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A curation assignment, its unit and its head must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' AND NOT r.ha THEN
    RAISE EXCEPTION 'The curation head is not active' USING ERRCODE = '23514';
  END IF;
  -- parallel assignments of one unit wait for each other, then the overlap is checked
  PERFORM pg_advisory_xact_lock(hashtext('curation-unit:' || NEW."orgUnitId"));
  IF EXISTS (SELECT 1 FROM "CurationAssignment" a WHERE a."orgUnitId" = NEW."orgUnitId" AND a."id" <> NEW."id"
             AND daterange(a."validFrom", a."validTo", '[]') && daterange(NEW."validFrom", NEW."validTo", '[]')) THEN
    RAISE EXCEPTION 'The unit already has a curation head for a part of these dates' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CurationAssignment_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CurationAssignment" FOR EACH ROW EXECUTE FUNCTION "curation_assignment_guard"();

-- The earlier model takes no new rows: one curation source only.
CREATE FUNCTION "curation_replaced_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Curations are kept as curation heads (persons) and dated assignments now' USING ERRCODE = '42501';
END $$;
CREATE TRIGGER "Curation_0_replaced" BEFORE INSERT ON "Curation" FOR EACH ROW EXECUTE FUNCTION "curation_replaced_guard"();
CREATE TRIGGER "StructureMapDraftCuration_0_replaced" BEFORE INSERT ON "StructureMapDraftCuration" FOR EACH ROW EXECUTE FUNCTION "curation_replaced_guard"();

-- KK is the code of a curation head, never the coding level of a unit.
CREATE FUNCTION "organisational_unit_kk_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."segmentId" IS NOT NULL AND (SELECT "position" FROM "CodeSegment" WHERE "id" = NEW."segmentId") = 1 THEN
    RAISE EXCEPTION 'The first coding level (KK) is the code of a curation head, not of a unit' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OrganisationalUnit_kk_guard" BEFORE INSERT OR UPDATE OF "segmentId" ON "OrganisationalUnit" FOR EACH ROW EXECUTE FUNCTION "organisational_unit_kk_guard"();
CREATE FUNCTION "draft_unit_kk_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."segmentId" IS NOT NULL AND (SELECT "position" FROM "CodeSegment" WHERE "id" = NEW."segmentId") = 1 THEN
    RAISE EXCEPTION 'The first coding level (KK) is the code of a curation head, not of a unit' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "StructureMapDraftUnit_kk_guard" BEFORE INSERT OR UPDATE OF "segmentId" ON "StructureMapDraftUnit" FOR EACH ROW EXECUTE FUNCTION "draft_unit_kk_guard"();
