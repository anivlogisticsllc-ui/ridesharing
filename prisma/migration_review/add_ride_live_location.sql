-- CreateEnum
CREATE TYPE "LocationSource" AS ENUM ('RIDER', 'VEHICLE');

-- CreateTable
CREATE TABLE "RideLiveLocation" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "source" "LocationSource" NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "accuracyMeters" DOUBLE PRECISION,
    "headingDegrees" DOUBLE PRECISION,
    "speedMetersSec" DOUBLE PRECISION,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RideLiveLocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RideLiveLocation_rideId_idx" ON "RideLiveLocation"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "RideLiveLocation_rideId_source_key" ON "RideLiveLocation"("rideId", "source");

-- AddForeignKey
ALTER TABLE "RideLiveLocation" ADD CONSTRAINT "RideLiveLocation_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE CASCADE ON UPDATE CASCADE;
