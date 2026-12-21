CREATE TABLE "FareRecovery" (
 "rideId" TEXT PRIMARY KEY, "riderId" TEXT NOT NULL,
 "sourceId" TEXT NOT NULL, "fareCents" INTEGER NOT NULL CHECK ("fareCents" > 0),
 "state" TEXT NOT NULL DEFAULT 'OPEN' CHECK ("state" IN ('OPEN','PAYING','PAID','WAIVED')),
 "paymentId" TEXT, "approvedAt" TIMESTAMP(3), "waivedBy" TEXT, "reason" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "FareRecovery_sourceId_key" ON "FareRecovery"("sourceId");
CREATE UNIQUE INDEX "FareRecovery_paymentId_key" ON "FareRecovery"("paymentId");
CREATE INDEX "FareRecovery_riderId_state_idx" ON "FareRecovery"("riderId","state");
ALTER TABLE "FareRecovery" ADD CONSTRAINT "FareRecovery_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "RidePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
