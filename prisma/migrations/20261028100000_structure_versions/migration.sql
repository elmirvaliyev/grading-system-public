-- Structure versions, step A (docs/11-structure-versions-plan.md, 2026-10-28): the foundation only.
--
-- The live structure stays in "OrganisationalUnit" / "Position" (the ACTIVE version); nothing there changes.
-- The version tables hold only (a) a DRAFT of a new structure and (b) the FROZEN content of a version that was
-- replaced. Version rows refer to the stable ids (OrganisationalUnit.id, Position.id) and to each other inside
-- the same version, and carry their own names, codes and links, so a frozen version never depends on today's
-- records. No version rows are written here: the active version is the live tables until it is frozen.
--
-- Initial version: one ACTIVE "Versiya 1 — köçürülmüş" per existing company (migrated = true). It records the
-- moment of this migration (migratedAt) and a summary of the live structure then; it is NOT a reconstructed
-- history, and its effective start is unknown (effectiveFrom NULL).

-- ── tables ──────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE "StructureVersion" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "no" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" DATE,
    "effectiveTo" DATE,
    "migrated" BOOLEAN NOT NULL DEFAULT false,
    "migratedAt" TIMESTAMPTZ(3),
    "migrationSummary" TEXT,
    "baseVersionId" INTEGER,
    "baseStamp" TEXT,
    "frozenAt" TIMESTAMPTZ(3),
    "note" TEXT,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMPTZ(3),
    "activatedBy" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "archivedBy" TEXT,
    "discardedAt" TIMESTAMPTZ(3),
    "discardedBy" TEXT,
    "discardReason" TEXT,
    CONSTRAINT "StructureVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "StructureVersion_companyId_no_key" ON "StructureVersion"("companyId", "no");
CREATE INDEX "StructureVersion_companyId_status_idx" ON "StructureVersion"("companyId", "status");
ALTER TABLE "StructureVersion" ADD CONSTRAINT "StructureVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StructureVersion" ADD CONSTRAINT "StructureVersion_baseVersionId_fkey" FOREIGN KEY ("baseVersionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "UnitVersion" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "versionId" INTEGER NOT NULL,
    "orgUnitId" INTEGER,
    "draftKey" TEXT NOT NULL,
    "externalRef" TEXT,
    "parentRowId" INTEGER,
    "managerRowId" INTEGER,
    "name" TEXT NOT NULL,
    "nameAz" TEXT,
    "nameEn" TEXT,
    "unitTypeId" INTEGER,
    "type" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "segmentId" INTEGER,
    "segmentCode" TEXT,
    "code" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "matchBasis" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UnitVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UnitVersion_versionId_orgUnitId_key" ON "UnitVersion"("versionId", "orgUnitId");
CREATE UNIQUE INDEX "UnitVersion_versionId_draftKey_key" ON "UnitVersion"("versionId", "draftKey");
CREATE INDEX "UnitVersion_versionId_parentRowId_idx" ON "UnitVersion"("versionId", "parentRowId");
CREATE INDEX "UnitVersion_orgUnitId_idx" ON "UnitVersion"("orgUnitId");
-- a segment code is unique among the children of one parent at one coding level, inside a version
CREATE UNIQUE INDEX "UnitVersion_segment_code_key" ON "UnitVersion"("versionId", "parentRowId", "segmentId", "segmentCode") NULLS NOT DISTINCT WHERE "segmentCode" IS NOT NULL;

CREATE TABLE "PositionVersion" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "versionId" INTEGER NOT NULL,
    "positionId" INTEGER,
    "draftKey" TEXT NOT NULL,
    "externalRef" TEXT,
    "unitRowId" INTEGER,
    "unit1RowId" INTEGER,
    "unit2RowId" INTEGER,
    "unit3RowId" INTEGER,
    "reportsToRowId" INTEGER,
    "pcode" TEXT,
    "codeState" TEXT NOT NULL,
    "ledgerId" INTEGER,
    "rowNo" INTEGER,
    "title" TEXT NOT NULL,
    "titleEn" TEXT,
    "titleDetail" TEXT NOT NULL DEFAULT '',
    "categoryL1" TEXT NOT NULL DEFAULT '',
    "categoryL2" TEXT NOT NULL DEFAULT '',
    "positionCategory" TEXT NOT NULL DEFAULT '',
    "jobFamilyGroup" TEXT NOT NULL DEFAULT '',
    "jobFamily" TEXT NOT NULL DEFAULT '',
    "jobFamilyId" INTEGER,
    "jobCategoryId" INTEGER,
    "headcount" INTEGER NOT NULL DEFAULT 0,
    "approvedHeadcount" INTEGER,
    "currentBudget" TEXT NOT NULL DEFAULT '0',
    "marketMin" TEXT,
    "marketMax" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "matchBasis" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PositionVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PositionVersion_versionId_positionId_key" ON "PositionVersion"("versionId", "positionId");
CREATE UNIQUE INDEX "PositionVersion_versionId_draftKey_key" ON "PositionVersion"("versionId", "draftKey");
CREATE UNIQUE INDEX "PositionVersion_versionId_pcode_key" ON "PositionVersion"("versionId", "pcode");
CREATE INDEX "PositionVersion_versionId_unitRowId_idx" ON "PositionVersion"("versionId", "unitRowId");
CREATE INDEX "PositionVersion_positionId_idx" ON "PositionVersion"("positionId");

CREATE TABLE "StructureLineage" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "versionId" INTEGER NOT NULL,
    "entity" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "groupKey" TEXT NOT NULL,
    "fromUnitId" INTEGER,
    "fromPositionId" INTEGER,
    "toUnitRowId" INTEGER,
    "toPositionRowId" INTEGER,
    "basis" TEXT NOT NULL,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMPTZ(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StructureLineage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "StructureLineage_versionId_groupKey_idx" ON "StructureLineage"("versionId", "groupKey");
CREATE INDEX "StructureLineage_fromUnitId_idx" ON "StructureLineage"("fromUnitId");
CREATE INDEX "StructureLineage_fromPositionId_idx" ON "StructureLineage"("fromPositionId");

-- ── foreign keys: history is never removed by a cascade ────────────────────────────────────────────────
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_orgUnitId_fkey" FOREIGN KEY ("orgUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_parentRowId_fkey" FOREIGN KEY ("parentRowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_managerRowId_fkey" FOREIGN KEY ("managerRowId") REFERENCES "PositionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_unitTypeId_fkey" FOREIGN KEY ("unitTypeId") REFERENCES "OrganisationalUnitType"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_segmentId_fkey" FOREIGN KEY ("segmentId") REFERENCES "CodeSegment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_unitRowId_fkey" FOREIGN KEY ("unitRowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_unit1RowId_fkey" FOREIGN KEY ("unit1RowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_unit2RowId_fkey" FOREIGN KEY ("unit2RowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_unit3RowId_fkey" FOREIGN KEY ("unit3RowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_reportsToRowId_fkey" FOREIGN KEY ("reportsToRowId") REFERENCES "PositionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_ledgerId_fkey" FOREIGN KEY ("ledgerId") REFERENCES "PositionCodeLedger"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_jobFamilyId_fkey" FOREIGN KEY ("jobFamilyId") REFERENCES "JobFamily"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_jobCategoryId_fkey" FOREIGN KEY ("jobCategoryId") REFERENCES "JobCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "StructureVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_fromUnitId_fkey" FOREIGN KEY ("fromUnitId") REFERENCES "OrganisationalUnit"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_fromPositionId_fkey" FOREIGN KEY ("fromPositionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_toUnitRowId_fkey" FOREIGN KEY ("toUnitRowId") REFERENCES "UnitVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_toPositionRowId_fkey" FOREIGN KEY ("toPositionRowId") REFERENCES "PositionVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ── values ─────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "StructureVersion" ADD CONSTRAINT "StructureVersion_values_check" CHECK (
  "status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED', 'DISCARDED') AND "no" >= 1 AND length(btrim("name")) > 0
  AND ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" >= "effectiveFrom")
  AND (NOT "migrated" OR "migratedAt" IS NOT NULL)
  AND ("status" <> 'ARCHIVED' OR "frozenAt" IS NOT NULL)
  AND ("status" <> 'DRAFT' OR "frozenAt" IS NULL)
  AND ("status" <> 'DISCARDED' OR ("discardedAt" IS NOT NULL AND length(btrim(coalesce("discardReason", ''))) > 0)));
-- one active structure and at most one open draft per company
CREATE UNIQUE INDEX "StructureVersion_one_active_key" ON "StructureVersion" ("companyId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "StructureVersion_one_draft_key" ON "StructureVersion" ("companyId") WHERE "status" = 'DRAFT';

ALTER TABLE "UnitVersion" ADD CONSTRAINT "UnitVersion_values_check" CHECK (
  "level" BETWEEN 1 AND 3 AND length(btrim("name")) > 0 AND length(btrim("draftKey")) > 0
  AND "matchBasis" IN ('STABLE_ID', 'EXTERNAL_KEY', 'ADMIN', 'NEW')
  AND ("matchBasis" = 'NEW' OR "orgUnitId" IS NOT NULL) -- a new unit gets its stable id when the version is activated
  AND ("segmentCode" IS NULL OR ("segmentCode" ~ '^[0-9]{2}$' AND "segmentCode" <> '00' AND "segmentId" IS NOT NULL))
  AND ("parentRowId" IS NULL OR "parentRowId" <> "id"));
ALTER TABLE "PositionVersion" ADD CONSTRAINT "PositionVersion_values_check" CHECK (
  length(btrim("title")) > 0 AND length(btrim("draftKey")) > 0 AND "headcount" >= 0
  AND ("approvedHeadcount" IS NULL OR "approvedHeadcount" >= 0)
  AND "codeState" IN ('PREVIEW', 'ISSUED', 'LEGACY')
  AND "matchBasis" IN ('STABLE_ID', 'EXTERNAL_KEY', 'ADMIN', 'NEW')
  AND ("matchBasis" = 'NEW' OR "positionId" IS NOT NULL) -- a new position gets its stable id when the version is activated
  AND ("codeState" <> 'PREVIEW' OR "pcode" IS NULL)
  AND ("codeState" = 'PREVIEW' OR "pcode" IS NOT NULL)
  AND ("reportsToRowId" IS NULL OR "reportsToRowId" <> "id"));
ALTER TABLE "StructureLineage" ADD CONSTRAINT "StructureLineage_values_check" CHECK (
  "entity" IN ('UNIT', 'POSITION') AND "kind" IN ('CONTINUE', 'NEW', 'ABOLISH', 'MERGE', 'SPLIT')
  AND "basis" IN ('STABLE_ID', 'EXTERNAL_KEY', 'ADMIN') AND length(btrim("groupKey")) > 0
  AND ("entity" = 'UNIT' OR ("fromUnitId" IS NULL AND "toUnitRowId" IS NULL))
  AND ("entity" = 'POSITION' OR ("fromPositionId" IS NULL AND "toPositionRowId" IS NULL))
  AND ("kind" = 'NEW') = (coalesce("fromUnitId", "fromPositionId") IS NULL)
  AND ("kind" = 'ABOLISH') = (coalesce("toUnitRowId", "toPositionRowId") IS NULL));

-- ── a version: allowed transitions; an archived or discarded version never changes ────────────────────
-- An ACTIVE version is the live tables: it gets rows only while it is being frozen (the transaction sets
-- nexora.structure_freeze to its id) and must be archived in the same transaction (deferred check below).
CREATE FUNCTION "structure_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE freezing boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN RAISE EXCEPTION 'Only a draft structure version can be removed; a used version is kept' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF NEW."baseVersionId" IS NOT NULL AND (SELECT "companyId" FROM "StructureVersion" WHERE "id" = NEW."baseVersionId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A structure version is based on a version of its own company' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" NOT IN ('DRAFT', 'ACTIVE') OR NEW."frozenAt" IS NOT NULL THEN
      RAISE EXCEPTION 'A structure version starts as a draft (or as the initial active version)' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" IN ('ARCHIVED', 'DISCARDED') THEN
    RAISE EXCEPTION 'An archived or discarded structure version does not change' USING ERRCODE = '42501';
  END IF;
  IF NEW."companyId" <> OLD."companyId" OR NEW."no" <> OLD."no" OR NEW."migrated" <> OLD."migrated"
     OR NEW."migratedAt" IS DISTINCT FROM OLD."migratedAt" OR NEW."migrationSummary" IS DISTINCT FROM OLD."migrationSummary"
     OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'The company, number and origin of a structure version do not change' USING ERRCODE = '42501';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
       (OLD."status" = 'DRAFT' AND NEW."status" IN ('ACTIVE', 'DISCARDED'))
    OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'ARCHIVED')) THEN
    RAISE EXCEPTION 'Structure version status % → % is not allowed', OLD."status", NEW."status" USING ERRCODE = '23514';
  END IF;
  freezing := coalesce(current_setting('nexora.structure_freeze', true), '') = OLD."id"::text;
  IF OLD."status" = 'ACTIVE' AND NEW."frozenAt" IS DISTINCT FROM OLD."frozenAt" AND (NOT freezing OR OLD."frozenAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'An active structure version is frozen once, by the archiving transaction' USING ERRCODE = '42501';
  END IF;
  NEW."updatedAt" := now();
  RETURN NEW;
END $$;
CREATE TRIGGER "StructureVersion_guard" BEFORE INSERT OR UPDATE OR DELETE ON "StructureVersion"
  FOR EACH ROW EXECUTE FUNCTION "structure_version_guard"();

-- at commit: a version that was frozen is no longer active (no second, stale copy of the live structure)
CREATE FUNCTION "structure_version_frozen_check"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM "StructureVersion" WHERE "id" = NEW."id" AND "status" = 'ACTIVE' AND "frozenAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'A frozen structure version must be archived in the same transaction' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER "StructureVersion_frozen_check" AFTER INSERT OR UPDATE ON "StructureVersion"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "structure_version_frozen_check"();

-- ── version rows: same company, same version, written only to a draft or while freezing ───────────────
CREATE FUNCTION "structure_version_row_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v record; rec record;
BEGIN
  IF TG_OP = 'DELETE' THEN rec := OLD; ELSE rec := NEW; END IF;
  IF TG_OP = 'UPDATE' AND (NEW."versionId" <> OLD."versionId" OR NEW."companyId" <> OLD."companyId") THEN
    RAISE EXCEPTION 'A version row stays in its version' USING ERRCODE = '42501';
  END IF;
  SELECT "status", "companyId", "frozenAt" INTO v FROM "StructureVersion" WHERE "id" = rec."versionId" FOR SHARE;
  IF v."companyId" IS DISTINCT FROM rec."companyId" THEN
    RAISE EXCEPTION 'A version row belongs to the company of its version' USING ERRCODE = '23514';
  END IF;
  IF v."status" IN ('ARCHIVED', 'DISCARDED') THEN
    RAISE EXCEPTION 'The rows of an archived or discarded structure version do not change' USING ERRCODE = '42501';
  END IF;
  IF v."status" = 'ACTIVE' AND (v."frozenAt" IS NOT NULL OR coalesce(current_setting('nexora.structure_freeze', true), '') <> rec."versionId"::text) THEN
    RAISE EXCEPTION 'The active structure is the live tables; its version rows are written only when it is frozen' USING ERRCODE = '42501';
  END IF;
  RETURN rec;
END $$;
CREATE TRIGGER "UnitVersion_row_guard" BEFORE INSERT OR UPDATE OR DELETE ON "UnitVersion" FOR EACH ROW EXECUTE FUNCTION "structure_version_row_guard"();
CREATE TRIGGER "PositionVersion_row_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PositionVersion" FOR EACH ROW EXECUTE FUNCTION "structure_version_row_guard"();
CREATE TRIGGER "StructureLineage_row_guard" BEFORE INSERT OR UPDATE OR DELETE ON "StructureLineage" FOR EACH ROW EXECUTE FUNCTION "structure_version_row_guard"();

-- references of a row: stable ids and lookups of the same company; other rows of the same version
CREATE FUNCTION "structure_row_same_version"(row_id integer, tbl text, version_id integer) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE found integer;
BEGIN
  IF row_id IS NULL THEN RETURN true; END IF;
  EXECUTE format('SELECT "versionId" FROM %I WHERE "id" = $1', tbl) INTO found USING row_id;
  RETURN found = version_id;
END $$;

CREATE FUNCTION "unit_version_refs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."orgUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."orgUnitId") IS DISTINCT FROM NEW."companyId"
     OR NEW."unitTypeId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnitType" WHERE "id" = NEW."unitTypeId") IS DISTINCT FROM NEW."companyId"
     OR NEW."segmentId" IS NOT NULL AND (SELECT s."companyId" FROM "CodeSegment" g JOIN "CodeScheme" s ON s."id" = g."schemeId" WHERE g."id" = NEW."segmentId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A unit version refers to a unit, unit type and coding level of its own company' USING ERRCODE = '23514';
  END IF;
  IF NOT "structure_row_same_version"(NEW."parentRowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."managerRowId", 'PositionVersion', NEW."versionId") THEN
    RAISE EXCEPTION 'A unit version refers to rows of its own structure version only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "UnitVersion_refs_guard" BEFORE INSERT OR UPDATE ON "UnitVersion" FOR EACH ROW EXECUTE FUNCTION "unit_version_refs_guard"();

CREATE FUNCTION "position_version_refs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."positionId" IS NOT NULL AND (SELECT "companyId" FROM "Position" WHERE "id" = NEW."positionId") IS DISTINCT FROM NEW."companyId"
     OR NEW."ledgerId" IS NOT NULL AND (SELECT "companyId" FROM "PositionCodeLedger" WHERE "id" = NEW."ledgerId") IS DISTINCT FROM NEW."companyId"
     OR NEW."jobFamilyId" IS NOT NULL AND (SELECT "companyId" FROM "JobFamily" WHERE "id" = NEW."jobFamilyId") IS DISTINCT FROM NEW."companyId"
     OR NEW."jobCategoryId" IS NOT NULL AND (SELECT "companyId" FROM "JobCategory" WHERE "id" = NEW."jobCategoryId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A position version refers to a position, code and lookups of its own company' USING ERRCODE = '23514';
  END IF;
  IF NOT "structure_row_same_version"(NEW."unitRowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."unit1RowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."unit2RowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."unit3RowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."reportsToRowId", 'PositionVersion', NEW."versionId") THEN
    RAISE EXCEPTION 'A position version refers to rows of its own structure version only' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PositionVersion_refs_guard" BEFORE INSERT OR UPDATE ON "PositionVersion" FOR EACH ROW EXECUTE FUNCTION "position_version_refs_guard"();

CREATE FUNCTION "structure_lineage_refs_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."fromUnitId" IS NOT NULL AND (SELECT "companyId" FROM "OrganisationalUnit" WHERE "id" = NEW."fromUnitId") IS DISTINCT FROM NEW."companyId"
     OR NEW."fromPositionId" IS NOT NULL AND (SELECT "companyId" FROM "Position" WHERE "id" = NEW."fromPositionId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A lineage link joins units or positions of one company' USING ERRCODE = '23514';
  END IF;
  IF NOT "structure_row_same_version"(NEW."toUnitRowId", 'UnitVersion', NEW."versionId")
     OR NOT "structure_row_same_version"(NEW."toPositionRowId", 'PositionVersion', NEW."versionId") THEN
    RAISE EXCEPTION 'A lineage link points to rows of its own structure version' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "StructureLineage_refs_guard" BEFORE INSERT OR UPDATE ON "StructureLineage" FOR EACH ROW EXECUTE FUNCTION "structure_lineage_refs_guard"();

-- ── the initial version: the state at this migration, not a reconstructed history ─────────────────────
-- BACKFILL BEGIN (tests/structure-versions.test.ts runs this block again: it must add nothing the second time)
INSERT INTO "StructureVersion" ("companyId", "no", "name", "status", "effectiveFrom", "migrated", "migratedAt", "migrationSummary", "note", "createdBy", "createdAt", "updatedAt", "activatedAt", "activatedBy")
SELECT c."id", 1, 'Versiya 1 — köçürülmüş', 'ACTIVE', NULL, true, now(),
       json_build_object(
         'units', (SELECT count(*) FROM "OrganisationalUnit" u WHERE u."companyId" = c."id" AND u."deletedAt" IS NULL),
         'unitsCoded', (SELECT count(*) FROM "OrganisationalUnit" u WHERE u."companyId" = c."id" AND u."deletedAt" IS NULL AND u."segmentCode" IS NOT NULL),
         'positions', (SELECT count(*) FROM "Position" p WHERE p."companyId" = c."id" AND p."deletedAt" IS NULL),
         'positionsWithUnit', (SELECT count(*) FROM "Position" p WHERE p."companyId" = c."id" AND p."deletedAt" IS NULL AND p."orgUnitId" IS NOT NULL),
         'assignments', (SELECT count(*) FROM "EmployeeAssignment" a WHERE a."companyId" = c."id"),
         'structureHash', (SELECT md5(coalesce(string_agg(concat_ws('|', u."id", u."parentId", u."level", u."code", u."segmentId", u."segmentCode", u."name", u."active"), ',' ORDER BY u."id"), ''))
                           FROM "OrganisationalUnit" u WHERE u."companyId" = c."id" AND u."deletedAt" IS NULL),
         'positionHash', (SELECT md5(coalesce(string_agg(concat_ws('|', p."id", p."pcode", p."orgUnitId", p."unit1Id", p."unit2Id", p."unit3Id", p."headcount", p."active"), ',' ORDER BY p."id"), ''))
                           FROM "Position" p WHERE p."companyId" = c."id" AND p."deletedAt" IS NULL)
       )::text,
       'Köçürmə anındakı vəziyyət: struktur tarixçəsi bərpa edilməyib. Qüvvəyə minmənin başlanğıc tarixi məlum deyil. Aktiv versiyanın məlumatı canlı struktur və vəzifə cədvəllərindədir; tərkibi bu versiya əvəz olunanda dondurulur.',
       'migration', now(), now(), now(), 'migration'
FROM "Company" c
WHERE NOT EXISTS (SELECT 1 FROM "StructureVersion" v WHERE v."companyId" = c."id")
ORDER BY c."id";
-- BACKFILL END
