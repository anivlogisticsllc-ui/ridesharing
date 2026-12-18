-- Record the first successful ride cancellation. Historical dates remain null.
ALTER TABLE "Ride" ADD COLUMN "cancelledAt" TIMESTAMP(3);
