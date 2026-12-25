BEGIN;
CREATE TABLE "LiveUsageFeeVersion" (
  "id" TEXT PRIMARY KEY,
  "previousKey" TEXT NOT NULL UNIQUE,
  "effectiveAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdBy" TEXT NOT NULL,
  "bands" JSONB NOT NULL,
  "overrideNote" TEXT
);
CREATE TRIGGER lock_usage_version BEFORE UPDATE OR DELETE ON "LiveUsageFeeVersion"
FOR EACH ROW EXECUTE FUNCTION hdriven_lock_usage_version();
CREATE INDEX "LiveUsageFeeVersion_effectiveAt_idx" ON "LiveUsageFeeVersion" ("effectiveAt");
CREATE TABLE "LiveUsageFeeRemoval" (
  "versionId" TEXT PRIMARY KEY REFERENCES "LiveUsageFeeVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  "removedBy" TEXT NOT NULL,
  "removedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reason" TEXT NOT NULL CHECK ("reason" IN ('REMOVE','EDIT','APPLY')),
  "replacementId" TEXT REFERENCES "LiveUsageFeeVersion"("id") ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE TRIGGER lock_usage_removal BEFORE UPDATE OR DELETE ON "LiveUsageFeeRemoval"
FOR EACH ROW EXECUTE FUNCTION hdriven_lock_usage_version();
CREATE FUNCTION hdriven_guard_live_usage_removal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."removedAt" := clock_timestamp() AT TIME ZONE 'UTC';
  IF NOT EXISTS (SELECT 1 FROM "LiveUsageFeeVersion"
    WHERE "id" = NEW."versionId" AND "effectiveAt" > NEW."removedAt") THEN
    RAISE EXCEPTION 'Only future versions may be removed';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER guard_usage_removal BEFORE INSERT ON "LiveUsageFeeRemoval"
FOR EACH ROW EXECUTE FUNCTION hdriven_guard_live_usage_removal();
COMMIT;
