-- Structure versions, step C (docs/11-structure-versions-plan.md, 2026-10-29): codes of a structure DRAFT.
--
-- A draft gets real, fixed codes from the SAME counters and ledgers as the live structure (no second counter):
--   positions  PositionCodeLedger rows with source DRAFT, tied to the draft and its row (positionVersionId);
--              positionId stays EMPTY, so no live position looks re-coded before an activation;
--   units      UnitCodeLedger rows tied to the draft and its row; a unit new in the draft has no live id yet,
--              so the codes of ITS children are counted under parentKey = -(its row id) — a key no live unit has.
-- A draft code that is replaced, taken out or discarded is retired with its reason and never issued again.
-- Curation of a NEW draft unit is decided in the draft (a head, or explicitly none): today's head is never
-- taken silently. Nothing here changes existing rows.

-- curation decision of a draft unit
ALTER TABLE "UnitVersion" ADD COLUMN "curationHeadId" INTEGER, ADD COLUMN "noCuration" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_curationHeadId_fkey" FOREIGN KEY ("curationHeadId") REFERENCES "CurationHead"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_curation_check" CHECK (NOT ("noCuration" AND "curationHeadId" IS NOT NULL));
CREATE INDEX "UnitVersion_curationHeadId_idx" ON "UnitVersion"("curationHeadId");

-- position codes of a draft
ALTER TABLE "PositionCodeLedger" ADD COLUMN "structureVersionId" INTEGER, ADD COLUMN "positionVersionId" INTEGER, ADD COLUMN "retireReason" TEXT;
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_structureVersionId_fkey" FOREIGN KEY ("structureVersionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_positionVersionId_fkey" FOREIGN KEY ("positionVersionId") REFERENCES "PositionVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "PositionCodeLedger_structureVersionId_idx" ON "PositionCodeLedger"("structureVersionId");
CREATE INDEX "PositionCodeLedger_positionVersionId_idx" ON "PositionCodeLedger"("positionVersionId");
ALTER TABLE "PositionCodeLedger" DROP CONSTRAINT "PositionCodeLedger_values_check";
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_values_check"
  CHECK ("prefix" ~ '^[0-9]+$' AND "code" ~ '^[0-9]+$' AND length("code") > length("prefix")
    AND left("code", length("prefix")) = "prefix" AND "seq" >= 1
    AND substr("code", length("prefix") + 1)::bigint = "seq" AND "source" IN ('FORM', 'IMPORT', 'RECODE', 'DRAFT')
    AND ("source" <> 'DRAFT' OR "structureVersionId" IS NOT NULL)
    AND ("retireReason" IS NULL OR ("retiredAt" IS NOT NULL AND "retireReason" IN ('RECODE', 'REISSUED', 'REMOVED', 'DISCARDED'))));

-- the ledger guard, extended: the draft link never changes; the row link only goes (when the row goes)
CREATE OR REPLACE FUNCTION "position_code_ledger_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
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
       OR (OLD."retiredAt" IS NOT NULL AND (NEW."retiredAt" IS DISTINCT FROM OLD."retiredAt" OR NEW."retireReason" IS DISTINCT FROM OLD."retireReason"))
       OR NEW."structureVersionId" IS DISTINCT FROM OLD."structureVersionId"
       OR (NEW."positionVersionId" IS DISTINCT FROM OLD."positionVersionId" AND NEW."positionVersionId" IS NOT NULL) THEN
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
  -- a draft code: issued to a row of a DRAFT of the same company, never tied to a live position yet
  IF NEW."source" = 'DRAFT' THEN
    IF NEW."positionId" IS NOT NULL OR (SELECT "status" FROM "StructureVersion" WHERE "id" = NEW."structureVersionId" AND "companyId" = NEW."companyId") IS DISTINCT FROM 'DRAFT'
       OR (NEW."positionVersionId" IS NOT NULL AND (SELECT "versionId" FROM "PositionVersion" WHERE "id" = NEW."positionVersionId") IS DISTINCT FROM NEW."structureVersionId") THEN
      RAISE EXCEPTION 'A draft position code belongs to a row of an open draft of the same company' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- structure codes of a draft
ALTER TABLE "UnitCodeLedger" ADD COLUMN "structureVersionId" INTEGER, ADD COLUMN "unitVersionId" INTEGER;
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_structureVersionId_fkey" FOREIGN KEY ("structureVersionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_unitVersionId_fkey" FOREIGN KEY ("unitVersionId") REFERENCES "UnitVersion"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "UnitCodeLedger_structureVersionId_idx" ON "UnitCodeLedger"("structureVersionId");
-- a negative parent key (a parent new in a draft) only for a draft code; its counter counts the same way
ALTER TABLE "UnitCodeCounter" DROP CONSTRAINT "UnitCodeCounter_values_check";
ALTER TABLE "UnitCodeCounter" ADD CONSTRAINT "UnitCodeCounter_values_check" CHECK ("lastCode" BETWEEN 0 AND 99);
ALTER TABLE "UnitCodeLedger" DROP CONSTRAINT "UnitCodeLedger_values_check";
ALTER TABLE "UnitCodeLedger" ADD CONSTRAINT "UnitCodeLedger_values_check" CHECK (("parentKey" >= 0 OR "structureVersionId" IS NOT NULL) AND "code" ~ '^[0-9]{2}$' AND "code" <> '00');

CREATE OR REPLACE FUNCTION "unit_code_ledger_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'An issued structure code stays in the history' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."code" <> OLD."code" OR NEW."parentKey" <> OLD."parentKey" OR NEW."segmentId" <> OLD."segmentId" OR NEW."companyId" <> OLD."companyId"
       OR NEW."issuedAt" <> OLD."issuedAt" OR NEW."issuedBy" <> OLD."issuedBy" OR NEW."draftId" IS DISTINCT FROM OLD."draftId"
       OR NEW."unitCode" IS DISTINCT FROM OLD."unitCode" OR (NEW."orgUnitId" IS DISTINCT FROM OLD."orgUnitId" AND NEW."orgUnitId" IS NOT NULL)
       OR NEW."structureVersionId" IS DISTINCT FROM OLD."structureVersionId"
       OR (NEW."unitVersionId" IS DISTINCT FROM OLD."unitVersionId" AND NEW."unitVersionId" IS NOT NULL) THEN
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
  IF NEW."structureVersionId" IS NOT NULL AND ((SELECT "status" FROM "StructureVersion" WHERE "id" = NEW."structureVersionId" AND "companyId" = NEW."companyId") IS DISTINCT FROM 'DRAFT'
     OR (NEW."unitVersionId" IS NOT NULL AND (SELECT "versionId" FROM "UnitVersion" WHERE "id" = NEW."unitVersionId") IS DISTINCT FROM NEW."structureVersionId")) THEN
    RAISE EXCEPTION 'A draft structure code belongs to a row of an open draft of the same company' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- the curation head of a draft unit belongs to the company of the row
CREATE OR REPLACE FUNCTION "unit_version_refs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."orgUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId"
     OR NEW."unitTypeId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnitType" WHERE "id" = NEW."unitTypeId") IS DISTINCT FROM NEW."companyId"
     OR NEW."segmentId" IS NOT NULL AND (SELECT s."companyId" FROM "CodeSegment" g JOIN "CodeScheme" s ON s."id" = g."schemeId" WHERE g."id" = NEW."segmentId") IS DISTINCT FROM NEW."companyId"
     OR NEW."curationHeadId" IS NOT NULL AND (SELECT "companyId" FROM "CurationHead" WHERE "id" = NEW."curationHeadId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A unit version refers to a unit, unit type, coding level and curation head of its own company' USING ERRCODE = '23514';
  END IF;
  IF NOT "structure_row_same_version"(NEW."parentRowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."managerRowId", 'PositionVersion', NEW."versionId") THEN
    RAISE EXCEPTION 'A unit version refers to rows of its own structure version only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
