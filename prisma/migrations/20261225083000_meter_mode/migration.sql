BEGIN;
CREATE TABLE "MeterModeEvent" (
 "id" SERIAL PRIMARY KEY, "scope" TEXT NOT NULL, "previousId" INTEGER NOT NULL,
 "actorId" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "expiresAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "MeterModeEvent_scope_previousId_key" ON "MeterModeEvent"("scope","previousId");
CREATE INDEX "MeterModeEvent_scope_id_idx" ON "MeterModeEvent"("scope","id");
ALTER TABLE "RideMeter" ADD COLUMN "testEventId" INTEGER REFERENCES "MeterModeEvent"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
 ALTER COLUMN "perMinuteCents" SET DEFAULT 20, ALTER COLUMN "perMileCents" SET DEFAULT 180;
CREATE INDEX "RideMeter_testEventId_idx" ON "RideMeter"("testEventId");
COMMIT;
