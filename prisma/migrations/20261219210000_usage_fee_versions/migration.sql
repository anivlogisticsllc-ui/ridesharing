BEGIN;
CREATE TABLE "UsageFeeVersion" (
  "id" TEXT PRIMARY KEY,
  "previousKey" TEXT NOT NULL UNIQUE,
  "effectiveAt" TIMESTAMP(3) NOT NULL UNIQUE,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" TEXT NOT NULL,
  "bands" JSONB NOT NULL,
  "overrideNote" TEXT
);
CREATE FUNCTION hdriven_lock_usage_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Publish a new usage fee version instead of changing history';
END;
$$;
CREATE TRIGGER lock_usage_version BEFORE UPDATE OR DELETE ON "UsageFeeVersion"
FOR EACH ROW EXECUTE FUNCTION hdriven_lock_usage_version();
COMMIT;
