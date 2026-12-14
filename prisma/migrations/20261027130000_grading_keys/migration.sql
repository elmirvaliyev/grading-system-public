-- Roadmap B4.2 (docs/09-lookups-structure-position-codes-plan.md): the fixed grading key of job families
-- and job categories, separate from their display names. Adds columns only; nothing is removed.
--
-- The key of every existing entry is its current nameAz: that is the text the calculation reads
-- today (Position.jobFamily / Position.positionCategory are equal to it — checked by
-- scripts/grading-key-check.ts before the migration), so all results stay bit-identical.
--
-- Uniqueness: the exact key per company here; the engine's own comparison (case-folded with
-- JavaScript toUpperCase) is enforced by the application (src/core/lookups.ts), because PostgreSQL's
-- upper() folds only ASCII letters under this server's locale and would not match the engine.

ALTER TABLE "JobFamily" ADD COLUMN "gradingKey" TEXT;
UPDATE "JobFamily" SET "gradingKey" = "nameAz";
ALTER TABLE "JobFamily" ALTER COLUMN "gradingKey" SET NOT NULL;
CREATE UNIQUE INDEX "JobFamily_companyId_gradingKey_key" ON "JobFamily"("companyId", "gradingKey");

ALTER TABLE "JobCategory" ADD COLUMN "gradingKey" TEXT;
UPDATE "JobCategory" SET "gradingKey" = "nameAz";
ALTER TABLE "JobCategory" ALTER COLUMN "gradingKey" SET NOT NULL;
CREATE UNIQUE INDEX "JobCategory_companyId_gradingKey_key" ON "JobCategory"("companyId", "gradingKey");
