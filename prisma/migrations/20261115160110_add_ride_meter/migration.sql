-- CreateTable
CREATE TABLE "RideMeter" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "baseFareCents" INTEGER NOT NULL DEFAULT 300,
    "perMinuteCents" INTEGER NOT NULL DEFAULT 50,
    "perMileCents" INTEGER NOT NULL DEFAULT 120,
    "distanceMiles" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "elapsedSeconds" INTEGER NOT NULL DEFAULT 0,
    "fareCents" INTEGER NOT NULL DEFAULT 0,
    "lastLatitude" DOUBLE PRECISION,
    "lastLongitude" DOUBLE PRECISION,
    "lastGpsRecordedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RideMeter_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RideMeter_rideId_key" ON "RideMeter"("rideId");

-- AddForeignKey
ALTER TABLE "RideMeter" ADD CONSTRAINT "RideMeter_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE;
