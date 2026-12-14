-- Roadmap B4.4 foundation (docs/09-lookups-structure-position-codes-plan.md §2.4, §2.5, §6.0): the
-- company's structure coding scheme, the coding level and code of a unit, and curations.
-- ADDITIVE ONLY: new tables and nullable columns. No existing row is changed: every unit stays
-- "not mapped" (segmentId / segmentCode NULL), no scheme or curation is created, level, unit1..3 and
-- every grading input are untouched. No PCODE is produced (CodeScheme.enabled defaults to false).

-- ── tables and columns (as Prisma generates them) ─────────────────────────────────────────────────
ALTER TABLE "OrganisationalUnit" ADD COLUMN "segmentCode" TEXT, ADD COLUMN "segmentId" INTEGER;

CREATE TABLE "CodeScheme" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "sequenceWidth" INTEGER NOT NULL DEFAULT 3,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "CodeScheme_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "CodeSegment" (
    "id" SERIAL NOT NULL,
    "schemeId" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "width" INTEGER NOT NULL DEFAULT 2,
    "active" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "CodeSegment_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Curation" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "orgUnitId" INTEGER NOT NULL,
    "headPositionId" INTEGER,
    "validFrom" TIMESTAMPTZ(3),
    "validTo" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "Curation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CodeScheme_companyId_key" ON "CodeScheme"("companyId");
CREATE UNIQUE INDEX "CodeSegment_schemeId_position_key" ON "CodeSegment"("schemeId", "position");
CREATE UNIQUE INDEX "CodeSegment_schemeId_code_key" ON "CodeSegment"("schemeId", "code");
CREATE UNIQUE INDEX "Curation_orgUnitId_key" ON "Curation"("orgUnitId");
CREATE INDEX "Curation_headPositionId_idx" ON "Curation"("headPositionId");
CREATE INDEX "OrganisationalUnit_segmentId_idx" ON "OrganisationalUnit"("segmentId");

ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "CodeSegment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CodeScheme" ADD CONSTRAINT "CodeScheme_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CodeSegment" ADD CONSTRAINT "CodeSegment_schemeId_fkey" FOREIGN KEY ("schemeId") REFERENCES "CodeScheme"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Curation" ADD CONSTRAINT "Curation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Curation" ADD CONSTRAINT "Curation_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Curation" ADD CONSTRAINT "Curation_headPositionId_fkey" FOREIGN KEY ("headPositionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── value rules ───────────────────────────────────────────────────────────────────────────────────
-- a structure code is two digits 01–99: 00 means "no unit on this level" in a PCODE and is never a unit's code
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_segmentCode_check"
  CHECK ("segmentCode" IS NULL OR ("segmentCode" ~ '^[0-9]{2}$' AND "segmentCode" <> '00'));
ALTER TABLE "OrganisationalUnit" ADD CONSTRAINT "OrganisationalUnit_segmentCode_level_check"
  CHECK ("segmentCode" IS NULL OR "segmentId" IS NOT NULL);
-- the approved format: two-letter level codes, two-digit structure codes, a three-digit position sequence
ALTER TABLE "CodeSegment" ADD CONSTRAINT "CodeSegment_values_check" CHECK ("code" ~ '^[A-Z]{2}$' AND "position" BETWEEN 1 AND 9 AND "width" = 2);
ALTER TABLE "CodeScheme" ADD CONSTRAINT "CodeScheme_sequenceWidth_check" CHECK ("sequenceWidth" = 3);
ALTER TABLE "Curation" ADD CONSTRAINT "Curation_validity_check" CHECK ("validTo" IS NULL OR "validFrom" IS NULL OR "validTo" >= "validFrom");

-- a structure code is unique per company, parent unit and coding level (decision 7). The roots
-- (parent NULL) count as one parent, so curations / top units of a level have unique codes too.
CREATE UNIQUE INDEX "OrganisationalUnit_segment_code_unique" ON "OrganisationalUnit" ("companyId", COALESCE("parentId", 0), "segmentId", "segmentCode") WHERE "segmentCode" IS NOT NULL;

-- ── coding level of a unit: one company, below its parent's level, above its sub-units' levels ──
CREATE FUNCTION "organisational_unit_segment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE seg_company integer; seg_pos integer; seg_scheme integer; parent_pos integer; first_pos integer;
BEGIN
  IF NEW."segmentId" IS NULL THEN
    IF EXISTS (SELECT 1 FROM "Curation" WHERE "orgUnitId" = NEW."id") THEN
      RAISE EXCEPTION 'Organisational unit % is a curation and must stay on the first coding level', NEW."id" USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  SELECT sc."companyId", s."position", s."schemeId" INTO seg_company, seg_pos, seg_scheme
    FROM "CodeSegment" s JOIN "CodeScheme" sc ON sc."id" = s."schemeId" WHERE s."id" = NEW."segmentId";
  IF seg_company IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'An organisational unit and its coding level must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF NEW."parentId" IS NOT NULL THEN
    SELECT s."position" INTO parent_pos FROM "OrganisationalUnit" u JOIN "CodeSegment" s ON s."id" = u."segmentId" WHERE u."id" = NEW."parentId";
    IF parent_pos IS NOT NULL AND parent_pos >= seg_pos THEN
      RAISE EXCEPTION 'The coding level of organisational unit % must be below the coding level of its parent unit', NEW."id" USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND EXISTS (
    SELECT 1 FROM "OrganisationalUnit" c JOIN "CodeSegment" s ON s."id" = c."segmentId" WHERE c."parentId" = NEW."id" AND s."position" <= seg_pos
  ) THEN
    RAISE EXCEPTION 'The coding level of organisational unit % must be above the coding levels of its sub-units', NEW."id" USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM "Curation" WHERE "orgUnitId" = NEW."id") THEN
    SELECT min(x."position") INTO first_pos FROM "CodeSegment" x WHERE x."schemeId" = seg_scheme;
    IF seg_pos <> first_pos THEN
      RAISE EXCEPTION 'Organisational unit % is a curation and must stay on the first coding level', NEW."id" USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "OrganisationalUnit_segment_guard" BEFORE INSERT OR UPDATE OF "segmentId", "segmentCode", "parentId", "companyId" ON "OrganisationalUnit"
  FOR EACH ROW EXECUTE FUNCTION "organisational_unit_segment_guard"();

-- ── a curation: a unit of the first coding level of the same company; a curator position of the same company ──
CREATE FUNCTION "curation_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE unit_company integer; unit_segment integer; seg_pos integer; first_pos integer; head_company integer;
BEGIN
  SELECT "companyId", "segmentId" INTO unit_company, unit_segment FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId";
  IF unit_company IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A curation and its organisational unit must belong to one company' USING ERRCODE = '23514';
  END IF;
  IF unit_segment IS NULL THEN
    RAISE EXCEPTION 'A curation needs an organisational unit on the first coding level' USING ERRCODE = '23514';
  END IF;
  SELECT s."position", (SELECT min(x."position") FROM "CodeSegment" x WHERE x."schemeId" = s."schemeId") INTO seg_pos, first_pos
    FROM "CodeSegment" s WHERE s."id" = unit_segment;
  IF seg_pos <> first_pos THEN
    RAISE EXCEPTION 'A curation needs an organisational unit on the first coding level' USING ERRCODE = '23514';
  END IF;
  IF NEW."headPositionId" IS NOT NULL THEN
    SELECT "companyId" INTO head_company FROM "Position" WHERE "id" = NEW."headPositionId";
    IF head_company IS DISTINCT FROM NEW."companyId" THEN
      RAISE EXCEPTION 'A curation and its curator position must belong to one company' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Curation_guard" BEFORE INSERT OR UPDATE ON "Curation" FOR EACH ROW EXECUTE FUNCTION "curation_guard"();
