ALTER TABLE "VehicleLiveLocation"
  ADD COLUMN "gpsPublisher" TEXT,
  ADD COLUMN "gpsBrowser" TEXT,
  ADD COLUMN "gpsInTrip" BOOLEAN NOT NULL DEFAULT FALSE;
