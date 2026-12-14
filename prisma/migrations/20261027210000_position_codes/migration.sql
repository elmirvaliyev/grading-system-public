-- Roadmap B4.5: automatic PCODE (docs/09 §2.6, §6.0). ADDITIVE ONLY: two new tables and two nullable
-- columns. No existing PCODE, unit, grading input or result changes; the 290 existing codes stay as they are.
--   PositionCodeCounter  the last position number per company and full structure prefix (raised under a row lock)
--   PositionCodeLedger   every automatic code ever issued; never deleted, so a code is never issued twice
--   Position.externalRef a stable outside key for re-importing a file (not the PCODE)
--   ImportJob.result     what an import produced, e.g. the codes actually issued per row

-- AlterTable
ALTER TABLE "ImportJob" ADD COLUMN     "result" TEXT;

-- AlterTable
ALTER TABLE "Position" ADD COLUMN     "externalRef" TEXT;

-- CreateTable
CREATE TABLE "PositionCodeCounter" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "prefix" TEXT NOT NULL,
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PositionCodeCounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PositionCodeLedger" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "positionId" INTEGER,
    "orgUnitId" INTEGER,
    "unitCode" TEXT,
    "source" TEXT NOT NULL,
    "importRunId" INTEGER,
    "issuedBy" TEXT NOT NULL,
    "issuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMPTZ(3),

    CONSTRAINT "PositionCodeLedger_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PositionCodeCounter_companyId_prefix_key" ON "PositionCodeCounter"("companyId", "prefix");

-- CreateIndex
CREATE INDEX "PositionCodeLedger_positionId_idx" ON "PositionCodeLedger"("positionId");

-- CreateIndex
CREATE UNIQUE INDEX "PositionCodeLedger_companyId_code_key" ON "PositionCodeLedger"("companyId", "code");

-- CreateIndex
CREATE UNIQUE INDEX "Position_companyId_externalRef_key" ON "Position"("companyId", "externalRef");

-- AddForeignKey
ALTER TABLE "PositionCodeCounter" ADD CONSTRAINT "PositionCodeCounter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Values
ALTER TABLE "PositionCodeCounter" ADD CONSTRAINT "PositionCodeCounter_values_check"
  CHECK ("prefix" ~ '^[0-9]+$' AND "lastSeq" >= 0);
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_values_check"
  CHECK ("prefix" ~ '^[0-9]+$' AND "code" ~ '^[0-9]+$' AND length("code") > length("prefix")
    AND left("code", length("prefix")) = "prefix" AND "seq" >= 1
    AND substr("code", length("prefix") + 1)::bigint = "seq" AND "source" IN ('FORM', 'IMPORT'));
ALTER TABLE "Position" ADD CONSTRAINT "Position_externalRef_check"
  CHECK ("externalRef" IS NULL OR ("externalRef" = btrim("externalRef") AND length("externalRef") BETWEEN 1 AND 100));

-- A counter only grows and is never removed: a number once issued stays used.
CREATE FUNCTION "position_code_counter_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A position code counter cannot be removed' USING ERRCODE = '42501';
  END IF;
  IF NEW."lastSeq" < OLD."lastSeq" OR NEW."prefix" <> OLD."prefix" OR NEW."companyId" <> OLD."companyId" THEN
    RAISE EXCEPTION 'A position code counter only counts up' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PositionCodeCounter_guard" BEFORE UPDATE OR DELETE ON "PositionCodeCounter" FOR EACH ROW EXECUTE FUNCTION "position_code_counter_guard"();

-- The ledger is history: rows are never deleted and an issued code never changes. Only a link to a
-- position or unit that was deleted becomes NULL, and a code can be retired once.
CREATE FUNCTION "position_code_ledger_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE c INTEGER; p TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An issued position code stays in the history' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."code" <> OLD."code" OR NEW."prefix" <> OLD."prefix" OR NEW."seq" <> OLD."seq" OR NEW."companyId" <> OLD."companyId"
       OR NEW."source" <> OLD."source" OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."issuedBy" <> OLD."issuedBy"
       OR NEW."importRunId" IS DISTINCT FROM OLD."importRunId" OR NEW."unitCode" IS DISTINCT FROM OLD."unitCode"
       OR (NEW."positionId" IS DISTINCT FROM OLD."positionId" AND NEW."positionId" IS NOT NULL)
       OR (NEW."orgUnitId" IS DISTINCT FROM OLD."orgUnitId" AND NEW."orgUnitId" IS NOT NULL)
       OR (OLD."retiredAt" IS NOT NULL AND NEW."retiredAt" IS DISTINCT FROM OLD."retiredAt") THEN
      RAISE EXCEPTION 'An issued position code stays in the history' USING ERRCODE = '42501';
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
  RETURN NEW;
END $$;
CREATE TRIGGER "PositionCodeLedger_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PositionCodeLedger" FOR EACH ROW EXECUTE FUNCTION "position_code_ledger_guard"();
