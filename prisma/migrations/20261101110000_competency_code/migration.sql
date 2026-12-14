-- Competency codes issued by the server: SR000001, SR000002, … per company, in the transaction that saves the competency
-- (src/core/competencies.ts). The counter only counts up and is never removed, so a code is never given twice — not
-- after a competency is deactivated or deleted either. Parallel saves wait for each other on the counter row (an
-- UPDATE … RETURNING), not on a MAX+1 read; a number whose code exists already (an older code) is skipped. Existing
-- codes stay as they are; the code of a competency is fixed (nexora_competency_guard).

CREATE TABLE "CompetencyCodeCounter" (
    "companyId" INTEGER NOT NULL,
    "lastNo" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CompetencyCodeCounter_pkey" PRIMARY KEY ("companyId"),
    CONSTRAINT "CompetencyCodeCounter_lastNo_check" CHECK ("lastNo" BETWEEN 0 AND 999999)
);
ALTER TABLE "CompetencyCodeCounter" ADD CONSTRAINT "CompetencyCodeCounter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "nexora_competency_code_counter_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'A competency code counter cannot be removed' USING ERRCODE = '42501'; END IF;
  IF NEW."companyId" <> OLD."companyId" THEN RAISE EXCEPTION 'A competency code counter keeps its company' USING ERRCODE = '23514'; END IF;
  IF NEW."lastNo" < OLD."lastNo" THEN RAISE EXCEPTION 'A competency code counter only counts up' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "CompetencyCodeCounter_guard" BEFORE UPDATE OR DELETE ON "CompetencyCodeCounter" FOR EACH ROW EXECUTE FUNCTION "nexora_competency_code_counter_guard"();
