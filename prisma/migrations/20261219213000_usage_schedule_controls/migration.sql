BEGIN;
ALTER TABLE "UsageFeeVersion" DROP CONSTRAINT IF EXISTS "UsageFeeVersion_effectiveAt_key";
DROP INDEX IF EXISTS "UsageFeeVersion_effectiveAt_key";
CREATE INDEX "UsageFeeVersion_effectiveAt_idx" ON "UsageFeeVersion" ("effectiveAt");
CREATE TABLE "UsageFeeRemoval" (
  "versionId" TEXT PRIMARY KEY REFERENCES "UsageFeeVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "removedBy" TEXT NOT NULL,
  "removedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reason" TEXT NOT NULL CHECK ("reason" IN ('REMOVE','EDIT','APPLY')),
  "replacementId" TEXT REFERENCES "UsageFeeVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER lock_usage_removal BEFORE UPDATE OR DELETE ON "UsageFeeRemoval"
FOR EACH ROW EXECUTE FUNCTION hdriven_lock_usage_version();
CREATE FUNCTION hdriven_guard_usage_removal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."removedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  IF NOT EXISTS (SELECT 1 FROM "UsageFeeVersion"
    WHERE "id" = NEW."versionId" AND "effectiveAt" > NEW."removedAt") THEN
    RAISE EXCEPTION 'Only future versions may be removed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_usage_removal BEFORE INSERT ON "UsageFeeRemoval"
FOR EACH ROW EXECUTE FUNCTION hdriven_guard_usage_removal();
COMMIT;
