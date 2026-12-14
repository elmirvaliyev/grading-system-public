-- Competencies, stage G1 (docs/12-position-competencies-plan.md, 2026-10-30): the scale library, the competency
-- library and the versioned competency profile of a position. A domain of its own: it refers to the shared Position
-- by its stable id (kept through PCODE changes and structure versions) and copies none of its data. No assessment,
-- score or period table yet (G2/G3). No rows are written here: the system scale 1–5 and the permissions are added
-- idempotently by the platform defaults (src/platform/defaults.ts).

-- CreateTable
CREATE TABLE "CompetencyScale" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAz" TEXT,
    "descriptionEn" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CompetencyScale_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyScaleVersion" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "scaleId" INTEGER NOT NULL,
    "no" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "lockedAt" TIMESTAMPTZ(3),
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "activatedAt" TIMESTAMPTZ(3),
    "activatedBy" TEXT,
    "archivedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CompetencyScaleVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetencyScaleLevel" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "scaleVersionId" INTEGER NOT NULL,
    "score" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAz" TEXT,
    "descriptionEn" TEXT,

    CONSTRAINT "CompetencyScaleLevel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Competency" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "code" TEXT NOT NULL,
    "nameAz" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "descriptionAz" TEXT,
    "descriptionEn" TEXT,
    "categoryId" INTEGER,
    "scaleId" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Competency_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PositionCompetencyProfile" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "positionId" INTEGER NOT NULL,
    "no" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "effectiveFrom" DATE,
    "effectiveTo" DATE,
    "basedOnId" INTEGER,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "activatedAt" TIMESTAMPTZ(3),
    "activatedBy" TEXT,
    "archivedAt" TIMESTAMPTZ(3),
    "discardedAt" TIMESTAMPTZ(3),
    "discardedBy" TEXT,

    CONSTRAINT "PositionCompetencyProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PositionCompetencyItem" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "profileId" INTEGER NOT NULL,
    "competencyId" INTEGER NOT NULL,
    "scaleVersionId" INTEGER NOT NULL,
    "requiredLevelId" INTEGER NOT NULL,
    "weight" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "PositionCompetencyItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompetencyScale_companyId_code_key" ON "CompetencyScale"("companyId", "code");

-- CreateIndex
CREATE INDEX "CompetencyScaleVersion_companyId_idx" ON "CompetencyScaleVersion"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "CompetencyScaleVersion_scaleId_no_key" ON "CompetencyScaleVersion"("scaleId", "no");

-- CreateIndex
CREATE UNIQUE INDEX "CompetencyScaleLevel_scaleVersionId_score_key" ON "CompetencyScaleLevel"("scaleVersionId", "score");

-- CreateIndex
CREATE INDEX "Competency_categoryId_idx" ON "Competency"("categoryId");

-- CreateIndex
CREATE INDEX "Competency_scaleId_idx" ON "Competency"("scaleId");

-- CreateIndex
CREATE UNIQUE INDEX "Competency_companyId_code_key" ON "Competency"("companyId", "code");

-- CreateIndex
CREATE INDEX "PositionCompetencyProfile_companyId_status_idx" ON "PositionCompetencyProfile"("companyId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PositionCompetencyProfile_positionId_no_key" ON "PositionCompetencyProfile"("positionId", "no");

-- CreateIndex
CREATE INDEX "PositionCompetencyItem_competencyId_idx" ON "PositionCompetencyItem"("competencyId");

-- CreateIndex
CREATE INDEX "PositionCompetencyItem_scaleVersionId_idx" ON "PositionCompetencyItem"("scaleVersionId");

-- CreateIndex
CREATE INDEX "PositionCompetencyItem_requiredLevelId_idx" ON "PositionCompetencyItem"("requiredLevelId");

-- CreateIndex
CREATE UNIQUE INDEX "PositionCompetencyItem_profileId_competencyId_key" ON "PositionCompetencyItem"("profileId", "competencyId");

-- AddForeignKey
ALTER TABLE "CompetencyScale" ADD CONSTRAINT "CompetencyScale_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyScaleVersion" ADD CONSTRAINT "CompetencyScaleVersion_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyScaleVersion" ADD CONSTRAINT "CompetencyScaleVersion_scaleId_fkey" FOREIGN KEY ("scaleId") REFERENCES "CompetencyScale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyScaleLevel" ADD CONSTRAINT "CompetencyScaleLevel_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetencyScaleLevel" ADD CONSTRAINT "CompetencyScaleLevel_scaleVersionId_fkey" FOREIGN KEY ("scaleVersionId") REFERENCES "CompetencyScaleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Competency" ADD CONSTRAINT "Competency_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Competency" ADD CONSTRAINT "Competency_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "LookupValue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Competency" ADD CONSTRAINT "Competency_scaleId_fkey" FOREIGN KEY ("scaleId") REFERENCES "CompetencyScale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyProfile" ADD CONSTRAINT "PositionCompetencyProfile_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyProfile" ADD CONSTRAINT "PositionCompetencyProfile_positionId_fkey" FOREIGN KEY ("positionId") REFERENCES "Position"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyProfile" ADD CONSTRAINT "PositionCompetencyProfile_basedOnId_fkey" FOREIGN KEY ("basedOnId") REFERENCES "PositionCompetencyProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PositionCompetencyProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_competencyId_fkey" FOREIGN KEY ("competencyId") REFERENCES "Competency"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_scaleVersionId_fkey" FOREIGN KEY ("scaleVersionId") REFERENCES "CompetencyScaleVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_requiredLevelId_fkey" FOREIGN KEY ("requiredLevelId") REFERENCES "CompetencyScaleLevel"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── rules Prisma cannot express ────────────────────────────────────────────────────────────────────────
ALTER TABLE "CompetencyScaleVersion" ADD CONSTRAINT "CompetencyScaleVersion_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED'));
ALTER TABLE "CompetencyScaleLevel" ADD CONSTRAINT "CompetencyScaleLevel_score_check" CHECK ("score" ~ '^-?[0-9]+(\.[0-9]+)?$');
ALTER TABLE "PositionCompetencyProfile" ADD CONSTRAINT "PositionCompetencyProfile_status_check" CHECK ("status" IN ('DRAFT', 'ACTIVE', 'ARCHIVED', 'DISCARDED'));
ALTER TABLE "PositionCompetencyProfile" ADD CONSTRAINT "PositionCompetencyProfile_dates_check" CHECK ("effectiveTo" IS NULL OR ("effectiveFrom" IS NOT NULL AND "effectiveTo" >= "effectiveFrom"));
ALTER TABLE "PositionCompetencyProfile" ADD CONSTRAINT "PositionCompetencyProfile_in_force_has_start_check" CHECK ("status" NOT IN ('ACTIVE', 'ARCHIVED') OR "effectiveFrom" IS NOT NULL);
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_weight_check" CHECK ("weight" IS NULL OR ("weight" ~ '^[0-9]+(\.[0-9]+)?$' AND "weight"::numeric > 0));
ALTER TABLE "PositionCompetencyItem" ADD CONSTRAINT "PositionCompetencyItem_sortOrder_check" CHECK ("sortOrder" >= 1);

-- one version of a scale in use for new links and one being prepared; one draft and one active profile per position
CREATE UNIQUE INDEX "CompetencyScaleVersion_one_active" ON "CompetencyScaleVersion"("scaleId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "CompetencyScaleVersion_one_draft" ON "CompetencyScaleVersion"("scaleId") WHERE "status" = 'DRAFT';
CREATE UNIQUE INDEX "PositionCompetencyProfile_one_active" ON "PositionCompetencyProfile"("positionId") WHERE "status" = 'ACTIVE';
CREATE UNIQUE INDEX "PositionCompetencyProfile_one_draft" ON "PositionCompetencyProfile"("positionId") WHERE "status" = 'DRAFT';

-- ── scale versions: status order, and a version in use stays locked ───────────────────────────────────────
CREATE FUNCTION "nexora_competency_scale_version_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' OR OLD."lockedAt" IS NOT NULL THEN RAISE EXCEPTION 'A competency scale version that was in use is history and stays' USING ERRCODE = '42501'; END IF;
    RETURN OLD;
  END IF;
  IF (SELECT "companyId" FROM "CompetencyScale" WHERE "id" = NEW."scaleId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A competency scale version belongs to the company of its scale (another company)' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."scaleId" <> OLD."scaleId" OR NEW."companyId" <> OLD."companyId" OR NEW."no" <> OLD."no" THEN
      RAISE EXCEPTION 'A competency scale version keeps its scale and number' USING ERRCODE = '23514';
    END IF;
    IF OLD."lockedAt" IS NOT NULL AND NEW."lockedAt" IS DISTINCT FROM OLD."lockedAt" THEN
      RAISE EXCEPTION 'A competency scale version in use stays locked' USING ERRCODE = '23514';
    END IF;
    IF NEW."status" <> OLD."status" AND NOT ((OLD."status" = 'DRAFT' AND NEW."status" = 'ACTIVE') OR (OLD."status" = 'ACTIVE' AND NEW."status" = 'ARCHIVED')) THEN
      RAISE EXCEPTION 'This status change of a competency scale version is not allowed' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."lockedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'A new competency scale version starts unlocked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyScaleVersion_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyScaleVersion" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_scale_version_guard"();

-- levels change only in a version nobody refers to yet (an archived version never changes)
CREATE FUNCTION "nexora_competency_scale_level_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v RECORD;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT "status", "lockedAt" INTO v FROM "CompetencyScaleVersion" WHERE "id" = OLD."scaleVersionId";
    IF v."lockedAt" IS NOT NULL OR v."status" = 'ARCHIVED' THEN
      RAISE EXCEPTION 'A competency scale version in use is locked: its levels do not change (create a new version)' USING ERRCODE = '42501';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT "status", "lockedAt", "companyId" INTO v FROM "CompetencyScaleVersion" WHERE "id" = NEW."scaleVersionId";
  IF v."lockedAt" IS NOT NULL OR v."status" = 'ARCHIVED' THEN
    RAISE EXCEPTION 'A competency scale version in use is locked: its levels do not change (create a new version)' USING ERRCODE = '42501';
  END IF;
  IF v."companyId" IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A competency scale level belongs to the company of its scale (another company)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyScaleLevel_guard" BEFORE INSERT OR UPDATE OR DELETE ON "CompetencyScaleLevel" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_scale_level_guard"();

-- ── competencies: own company's scale, a competency category, a fixed code and (once used) a fixed scale ────
CREATE FUNCTION "nexora_competency_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT "companyId" FROM "CompetencyScale" WHERE "id" = NEW."scaleId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A competency uses a scale of its own company (another company)' USING ERRCODE = '23514';
  END IF;
  IF NEW."categoryId" IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM "LookupValue" v JOIN "LookupType" t ON t."id" = v."typeId"
       WHERE v."id" = NEW."categoryId" AND t."code" = 'COMPETENCY_CATEGORY' AND (t."companyId" IS NULL OR t."companyId" = NEW."companyId")) THEN
    RAISE EXCEPTION 'The category of a competency is a value of the competency category list' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."code" <> OLD."code" OR NEW."companyId" <> OLD."companyId" THEN
      RAISE EXCEPTION 'A competency keeps its code and company' USING ERRCODE = '23514';
    END IF;
    IF NEW."scaleId" <> OLD."scaleId" AND EXISTS (SELECT 1 FROM "PositionCompetencyItem" WHERE "competencyId" = OLD."id") THEN
      RAISE EXCEPTION 'The scale of a competency used in a profile is fixed' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "Competency_guard" BEFORE INSERT OR UPDATE ON "Competency" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_guard"();

-- ── profile versions: a draft changes; the active one only ends; a replaced or discarded one stays as it is ──
CREATE FUNCTION "nexora_competency_profile_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A competency profile version is history and stays (a draft is discarded, not deleted)' USING ERRCODE = '42501'; END IF;
  IF (SELECT "companyId" FROM "Position" WHERE "id" = NEW."positionId") IS DISTINCT FROM NEW."companyId" THEN
    RAISE EXCEPTION 'A competency profile belongs to the company of its position (another company)' USING ERRCODE = '23514';
  END IF;
  IF NEW."basedOnId" IS NOT NULL AND (SELECT "positionId" FROM "PositionCompetencyProfile" WHERE "id" = NEW."basedOnId") IS DISTINCT FROM NEW."positionId" THEN
    RAISE EXCEPTION 'A competency profile draft is copied from a version of the same position' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'DRAFT' THEN RAISE EXCEPTION 'A competency profile version starts as a draft' USING ERRCODE = '23514'; END IF;
  ELSE
    IF NEW."positionId" <> OLD."positionId" OR NEW."companyId" <> OLD."companyId" OR NEW."no" <> OLD."no" OR NEW."basedOnId" IS DISTINCT FROM OLD."basedOnId" THEN
      RAISE EXCEPTION 'A competency profile version keeps its position and number' USING ERRCODE = '23514';
    END IF;
    IF OLD."status" IN ('ARCHIVED', 'DISCARDED') THEN
      RAISE EXCEPTION 'A replaced or discarded competency profile version does not change' USING ERRCODE = '42501';
    END IF;
    IF OLD."status" = 'ACTIVE' AND NOT (NEW."status" = 'ARCHIVED' AND NEW."effectiveFrom" = OLD."effectiveFrom"
         AND NEW."activatedAt" IS NOT DISTINCT FROM OLD."activatedAt" AND NEW."activatedBy" IS NOT DISTINCT FROM OLD."activatedBy") THEN
      RAISE EXCEPTION 'The active competency profile does not change: edit a new draft version' USING ERRCODE = '42501';
    END IF;
    IF OLD."status" = 'DRAFT' AND NEW."status" NOT IN ('DRAFT', 'ACTIVE', 'DISCARDED') THEN
      RAISE EXCEPTION 'This status change of a competency profile is not allowed' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- the versions in force of one position never overlap
  IF NEW."status" IN ('ACTIVE', 'ARCHIVED') AND EXISTS (
       SELECT 1 FROM "PositionCompetencyProfile" o
       WHERE o."positionId" = NEW."positionId" AND o."id" <> NEW."id" AND o."status" IN ('ACTIVE', 'ARCHIVED')
         AND daterange(o."effectiveFrom", o."effectiveTo", '[]') && daterange(NEW."effectiveFrom", NEW."effectiveTo", '[]')) THEN
    RAISE EXCEPTION 'The dates of this competency profile version overlap another version of the position' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PositionCompetencyProfile_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PositionCompetencyProfile" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_profile_guard"();

-- ── profile lines: only in a draft; the level is one of the chosen scale version; all of one company ─────────
CREATE FUNCTION "nexora_competency_item_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p RECORD; c RECORD; v RECORD;
BEGIN
  IF TG_OP <> 'INSERT' AND (SELECT "status" FROM "PositionCompetencyProfile" WHERE "id" = OLD."profileId") <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only a draft competency profile changes: the active one is replaced by a new version' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT "status", "companyId" INTO p FROM "PositionCompetencyProfile" WHERE "id" = NEW."profileId";
  IF p."status" <> 'DRAFT' THEN
    RAISE EXCEPTION 'Only a draft competency profile changes: the active one is replaced by a new version' USING ERRCODE = '42501';
  END IF;
  SELECT "companyId", "scaleId" INTO c FROM "Competency" WHERE "id" = NEW."competencyId";
  SELECT "companyId", "scaleId", "status" INTO v FROM "CompetencyScaleVersion" WHERE "id" = NEW."scaleVersionId";
  IF p."companyId" <> NEW."companyId" OR c."companyId" <> NEW."companyId" OR v."companyId" <> NEW."companyId" THEN
    RAISE EXCEPTION 'A competency profile line refers to records of one company only (another company)' USING ERRCODE = '23514';
  END IF;
  IF v."scaleId" <> c."scaleId" THEN
    RAISE EXCEPTION 'The scale version of a competency profile line is a version of the scale of the competency' USING ERRCODE = '23514';
  END IF;
  IF v."status" = 'DRAFT' THEN
    RAISE EXCEPTION 'A draft competency scale version cannot be used yet' USING ERRCODE = '23514';
  END IF;
  IF (SELECT "scaleVersionId" FROM "CompetencyScaleLevel" WHERE "id" = NEW."requiredLevelId") IS DISTINCT FROM NEW."scaleVersionId" THEN
    RAISE EXCEPTION 'The required level must be a level of the competency scale chosen for the line' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PositionCompetencyItem_guard" BEFORE INSERT OR UPDATE OR DELETE ON "PositionCompetencyItem" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_item_guard"();

-- the first line that uses a scale version locks it: its levels never change afterwards
CREATE FUNCTION "nexora_competency_item_lock_scale"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "CompetencyScaleVersion" SET "lockedAt" = CURRENT_TIMESTAMP WHERE "id" = NEW."scaleVersionId" AND "lockedAt" IS NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER "PositionCompetencyItem_lock_scale" AFTER INSERT OR UPDATE OF "scaleVersionId" ON "PositionCompetencyItem" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_item_lock_scale"();
