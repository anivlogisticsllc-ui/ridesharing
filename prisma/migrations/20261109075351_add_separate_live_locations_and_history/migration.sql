/*
  Warnings:

  - You are about to drop the `RideLiveLocation` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "RideLiveLocation" DROP CONSTRAINT "RideLiveLocation_rideId_fkey";

-- DropTable
DROP TABLE "RideLiveLocation";

-- CreateTable
CREATE TABLE "RiderLiveLocation" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "headingDegrees" DOUBLE PRECISION,
    "speedMetersSec" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RiderLiveLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VehicleLiveLocation" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "headingDegrees" DOUBLE PRECISION,
    "speedMetersSec" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VehicleLiveLocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RideLocationHistory" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "source" "LocationSource" NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "headingDegrees" DOUBLE PRECISION,
    "speedMetersSec" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RideLocationHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RiderLiveLocation_rideId_key" ON "RiderLiveLocation"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "VehicleLiveLocation_rideId_key" ON "VehicleLiveLocation"("rideId");

-- CreateIndex
CREATE INDEX "RideLocationHistory_rideId_recordedAt_idx" ON "RideLocationHistory"("rideId", "recordedAt");

-- CreateIndex
CREATE INDEX "RideLocationHistory_createdAt_idx" ON "RideLocationHistory"("createdAt");

-- AddForeignKey
ALTER TABLE "RiderLiveLocation" ADD CONSTRAINT "RiderLiveLocation_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VehicleLiveLocation" ADD CONSTRAINT "VehicleLiveLocation_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RideLocationHistory" ADD CONSTRAINT "RideLocationHistory_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE;
