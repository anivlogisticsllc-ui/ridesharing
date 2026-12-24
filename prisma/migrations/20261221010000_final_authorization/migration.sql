CREATE TABLE "FinalAuthorization" (
  "paymentId" TEXT NOT NULL PRIMARY KEY,
  "rideId" TEXT NOT NULL,
  "originalId" TEXT NOT NULL,
  "replacementId" TEXT NOT NULL,
  "originalCents" INTEGER NOT NULL,
  "fareCents" INTEGER NOT NULL,
  "tipCents" INTEGER NOT NULL,
  "releaseStartedAt" TIMESTAMP(3),
  "linkedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "FinalAuthorization_rideId_key" ON "FinalAuthorization"("rideId");
CREATE UNIQUE INDEX "FinalAuthorization_originalId_key" ON "FinalAuthorization"("originalId");
CREATE UNIQUE INDEX "FinalAuthorization_replacementId_key" ON "FinalAuthorization"("replacementId");
