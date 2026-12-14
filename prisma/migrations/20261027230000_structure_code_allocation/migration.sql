-- Roadmap B4.4 (applying the map, by branch): two-digit structure codes (docs/09 §2.6, §6.0.1).
-- ADDITIVE ONLY: two new tables and one guard. No existing unit, code, PCODE or grading input changes.
--   UnitCodeCounter  last two-digit code per company + parent unit (0 = top) + coding level, raised under a row lock
--   UnitCodeLedger   every structure code ever issued (the reservation history); never deleted, never reused
--   a unit that has a coding level keeps its level, code and place: moving or recoding it is not available yet
--   (it would change the automatic PCODEs below it without a history)

-- CreateTable
CREATE TABLE "UnitCodeCounter" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "parentKey" INTEGER NOT NULL,
    "segmentId" INTEGER NOT NULL,
    "lastCode" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "UnitCodeCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnitCodeLedger" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "parentKey" INTEGER NOT NULL,
    "segmentId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "orgUnitId" INTEGER,
    "unitCode" TEXT,
    "draftId" INTEGER,
    "issuedBy" TEXT NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnitCodeLedger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UnitCodeCounter_companyId_parentKey_segmentId_key" ON "UnitCodeCounter"("companyId", "parentKey", "segmentId");

-- CreateIndex
CREATE INDEX "UnitCodeLedger_orgUnitId_idx" ON "UnitCodeLedger"("orgUnitId");

-- CreateIndex
CREATE UNIQUE INDEX "UnitCodeLedger_companyId_parentKey_segmentId_code_key" ON "UnitCodeLedger"("companyId", "parentKey", "segmentId", "code");

-- AddForeignKey
ALTER TABLE "UnitCodeCounter" ADD CONSTRAINT "UnitCodeCounter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitCodeCounter" ADD CONSTRAINT "UnitCodeCounter_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "CodeSegment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "CodeSegment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Values: a real unit never gets 00 (00 is "no unit on this level" in a PCODE)
ALTER TABLE "UnitCodeCounter" ADD CONSTRAINT "UnitCodeCounter_values_check" CHECK ("parentKey" >= 0 AND "lastCode" BETWEEN 0 AND 99);
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_values_check" CHECK ("parentKey" >= 0 AND "code" ~ '^[0-9]{2}$' AND "code" <> '00');

CREATE FUNCTION "unit_code_counter_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A structure code counter cannot be removed' USING ERRCODE = '42501';
  END IF;
  IF NEW."lastCode" < OLD."lastCode" OR NEW."parentKey" <> OLD."parentKey" OR NEW."segmentId" <> OLD."segmentId" OR NEW."companyId" <> OLD."companyId" THEN
    RAISE EXCEPTION 'A structure code counter only counts up' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "UnitCodeCounter_guard" BEFORE UPDATE OR DELETE ON "UnitCodeCounter" FOR EACH ROW EXECUTE FUNCTION "unit_code_counter_guard"();

CREATE FUNCTION "unit_code_ledger_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An issued structure code stays in the history' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."code" <> OLD."code" OR NEW."parentKey" <> OLD."parentKey" OR NEW."segmentId" <> OLD."segmentId" OR NEW."companyId" <> OLD."companyId"
       OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."issuedBy" <> OLD."issuedBy" OR NEW."draftId" IS DISTINCT FROM OLD."draftId"
       OR NEW."unitCode" IS DISTINCT FROM OLD."unitCode" OR (NEW."orgUnitId" IS DISTINCT FROM OLD."orgUnitId" AND NEW."orgUnitId" IS NOT NULL) THEN
      RAISE EXCEPTION 'An issued structure code stays in the history' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF (SELECT s."companyId" FROM "CodeSegment" g JOIN "CodeScheme" s ON s."id" = g."schemeId" WHERE g."id" = NEW."segmentId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A structure code and its coding level must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."orgUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A structure code and its organisational unit must belong to one company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "UnitCodeLedger_guard" BEFORE INSERT OR UPDATE OR DELETE ON "UnitCodeLedger" FOR EACH ROW EXECUTE FUNCTION "unit_code_ledger_guard"();

-- A coded unit keeps its coding level, its code, its parent and its level.
CREATE FUNCTION "organisational_unit_coded_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."segmentCode" IS NOT NULL AND (NEW."segmentCode" IS DISTINCT FROM OLD."segmentCode" OR NEW."segmentId" IS DISTINCT FROM OLD."segmentId"
       OR NEW."parentId" IS DISTINCT FROM OLD."parentId" OR NEW."level" <> OLD."level" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'A coded organisational unit keeps its coding level, code and place: moving or recoding it is not available yet' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OrganisationalUnit_coded_guard" BEFORE UPDATE OF "segmentId", "segmentCode", "parentId", "level", "companyId" ON "OrganisationalUnit"
  FOR EACH ROW EXECUTE FUNCTION "organisational_unit_coded_guard"();
