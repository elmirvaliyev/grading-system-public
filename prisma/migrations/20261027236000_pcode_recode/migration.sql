-- Roadmap E (2026-10-27): re-coding positions whose KK changed because their curation head changed.
-- A re-coded position gets a new automatic code (source RECODE); the old one stays in the ledger, retired.
ALTER TABLE "PositionCodeLedger" DROP CONSTRAINT "PositionCodeLedger_values_check";
ALTER TABLE "PositionCodeLedger" ADD CONSTRAINT "PositionCodeLedger_values_check"
  CHECK ("prefix" ~ '^[0-9]+$' AND "code" ~ '^[0-9]+$' AND length("code") > length("prefix")
    AND left("code", length("prefix")) = "prefix" AND "seq" >= 1
    AND substr("code", length("prefix") + 1)::bigint = "seq" AND "source" IN ('FORM', 'IMPORT', 'RECODE'));
