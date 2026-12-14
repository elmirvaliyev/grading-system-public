-- Roadmap B4.1 (rest): order and AZ/EN descriptions of the reference lists. Adds columns only;
-- nothing is removed, no key, code, name or grading value changes.
--
-- Job families and categories get an explicit order. Until now their dropdowns were sorted by the
-- Azerbaijani name, so the order is filled with exactly that (per company, ties by id): nobody sees
-- a different list after the migration. Unit types and lookup values already have an order.

ALTER TABLE "JobFamily" ADD COLUMN "descriptionAz" TEXT, ADD COLUMN "descriptionEn" TEXT, ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 1;
UPDATE "JobFamily" f SET "sortOrder" = o.n
  FROM (SELECT "id", row_number() OVER (PARTITION BY "companyId" ORDER BY "nameAz", "id")::int AS n FROM "JobFamily") o
  WHERE o."id" = f."id";

ALTER TABLE "JobCategory" ADD COLUMN "descriptionAz" TEXT, ADD COLUMN "descriptionEn" TEXT, ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 1;
UPDATE "JobCategory" c SET "sortOrder" = o.n
  FROM (SELECT "id", row_number() OVER (PARTITION BY "companyId" ORDER BY "nameAz", "id")::int AS n FROM "JobCategory") o
  WHERE o."id" = c."id";

ALTER TABLE "OrganisationalUnitType" ADD COLUMN "descriptionAz" TEXT, ADD COLUMN "descriptionEn" TEXT;
ALTER TABLE "LookupValue" ADD COLUMN "descriptionAz" TEXT, ADD COLUMN "descriptionEn" TEXT;
