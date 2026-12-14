-- The business day: one rule for the program and the database (docs/13-business-day.md).
--
-- Moments (createdAt, endedAt, …) are UTC instants. A calendar day (DATE columns, and the date-only values kept as
-- UTC midnight) is a day of the company's calendar: the date of an instant in the company's time zone
-- (Company.timezone, IANA). The database used current_date — the date in the session's time zone — while the program
-- cut the UTC date: between 00:00 and 04:00 in Baku they named different days, and the curation guard refused an end
-- the program called "yesterday".
--
-- nexora_business_day(company) is the company's day at the START of the current transaction (transaction_timestamp),
-- so one transaction keeps one day even when it runs across midnight; the program reads its day from this function
-- inside the transaction it writes in. Test databases (named nexora_test_*, which a session cannot change) may set a
-- clock for the transaction (nexora.test_now); on any other database that setting is ignored.

CREATE FUNCTION "nexora_business_day"(p_company INTEGER) RETURNS DATE LANGUAGE plpgsql STABLE AS $$
DECLARE
  at TIMESTAMPTZ := transaction_timestamp();
  tz TEXT;
  t TEXT;
BEGIN
  IF current_database() LIKE 'nexora\_test\_%' THEN
    t := current_setting('nexora.test_now', true);
    IF t IS NOT NULL AND t <> '' THEN at := t::timestamptz; END IF;
  END IF;
  SELECT c."timezone" INTO tz FROM "Company" c WHERE c."id" = p_company;
  RETURN (at AT TIME ZONE COALESCE(NULLIF(tz, ''), 'Asia/Baku'))::date;
END $$;

-- The curation assignment guard of migration 20261027233000, with the company's business day instead of current_date.
CREATE OR REPLACE FUNCTION "curation_assignment_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r RECORD; bd DATE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."validFrom" <= nexora_business_day(OLD."companyId") THEN
      RAISE EXCEPTION 'A curation assignment that has started stays in the history: end it instead' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    bd := nexora_business_day(OLD."companyId");
    IF NEW."orgUnitId" <> OLD."orgUnitId" OR NEW."headId" <> OLD."headId" OR NEW."companyId" <> OLD."companyId" OR NEW."reason" <> OLD."reason"
       OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt"
       OR (NEW."validFrom" <> OLD."validFrom" AND (OLD."validFrom" <= bd OR NEW."validFrom" <= bd))
       OR (NEW."validTo" IS DISTINCT FROM OLD."validTo" AND ((OLD."validTo" IS NOT NULL AND OLD."validTo" < bd) OR (NEW."validTo" IS NOT NULL AND NEW."validTo" < bd - 1))) THEN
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
