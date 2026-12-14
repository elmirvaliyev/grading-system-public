-- The audit trail is append-only. Application code only ever INSERTs into "AuditLog"; this trigger
-- makes the database refuse UPDATE, DELETE and TRUNCATE as well, whoever connects.
--
-- A documented maintenance procedure (Platform Owner, e.g. a legal retention purge) may lift the
-- block for ONE transaction with:   SET LOCAL nexora.audit_maintenance = 'on';
-- and must write its own audit entry describing what it did.

CREATE FUNCTION nexora_audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('nexora.audit_maintenance', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  RAISE EXCEPTION 'The audit trail is append-only: % on "AuditLog" is not allowed', TG_OP USING ERRCODE = '42501';
END $$;

CREATE TRIGGER "AuditLog_no_update_delete" BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION nexora_audit_append_only();
CREATE TRIGGER "AuditLog_no_truncate" BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION nexora_audit_append_only();

COMMENT ON TABLE "AuditLog" IS 'Central audit trail (append-only, see migration 20261006121100_audit_append_only).';
