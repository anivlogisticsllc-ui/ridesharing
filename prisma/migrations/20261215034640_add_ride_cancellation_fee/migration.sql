-- CreateEnum
CREATE TYPE "RideCancellationFeeStatus" AS ENUM ('PENDING', 'PROCESSING', 'REVIEW_REQUIRED', 'CAPTURED_FEE_PENDING', 'CONFIRMED', 'FAILED', 'WAIVED', 'PARTIALLY_REFUNDED', 'REFUNDED');

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "cancellationFeeDisclosedCents" INTEGER,
ADD COLUMN     "cancellationFeePolicyAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "cancellationFeePolicyVersion" TEXT;

-- CreateTable
CREATE TABLE "RideCancellationFee" (
    "id" TEXT NOT NULL,
    "rideId" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "driverId" TEXT NOT NULL,
    "sourceRidePaymentId" TEXT,
    "previousRideStatus" "RideStatus" NOT NULL,
    "originalPaymentType" "PaymentType" NOT NULL,
    "policyVersion" TEXT NOT NULL,
    "policyAcceptedAt" TIMESTAMP(3) NOT NULL,
    "cancelledAt" TIMESTAMP(3) NOT NULL,
    "feeAmountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "platformFeeCents" INTEGER NOT NULL,
    "processorFeeCents" INTEGER,
    "driverNetCents" INTEGER,
    "capturedAmountCents" INTEGER,
    "refundedAmountCents" INTEGER NOT NULL DEFAULT 0,
    "status" "RideCancellationFeeStatus" NOT NULL DEFAULT 'PENDING',
    "idempotencyKey" TEXT NOT NULL,
    "stripePaymentIntentId" TEXT,
    "stripeChargeId" TEXT,
    "stripeBalanceTransactionId" TEXT,
    "capturedAt" TIMESTAMP(3),
    "reconciledAt" TIMESTAMP(3),
    "reviewReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RideCancellationFee_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RideCancellationFee_rideId_key" ON "RideCancellationFee"("rideId");

-- CreateIndex
CREATE UNIQUE INDEX "RideCancellationFee_sourceRidePaymentId_key" ON "RideCancellationFee"("sourceRidePaymentId");

-- CreateIndex
CREATE UNIQUE INDEX "RideCancellationFee_idempotencyKey_key" ON "RideCancellationFee"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "RideCancellationFee_stripePaymentIntentId_key" ON "RideCancellationFee"("stripePaymentIntentId");

-- CreateIndex
CREATE UNIQUE INDEX "RideCancellationFee_stripeChargeId_key" ON "RideCancellationFee"("stripeChargeId");

-- CreateIndex
CREATE UNIQUE INDEX "RideCancellationFee_stripeBalanceTransactionId_key" ON "RideCancellationFee"("stripeBalanceTransactionId");

-- CreateIndex
CREATE INDEX "RideCancellationFee_driverId_status_idx" ON "RideCancellationFee"("driverId", "status");

-- CreateIndex
CREATE INDEX "RideCancellationFee_riderId_cancelledAt_idx" ON "RideCancellationFee"("riderId", "cancelledAt");

-- CreateIndex
CREATE INDEX "RideCancellationFee_bookingId_idx" ON "RideCancellationFee"("bookingId");

-- AddForeignKey
ALTER TABLE "RideCancellationFee" ADD CONSTRAINT "RideCancellationFee_rideId_fkey" FOREIGN KEY ("rideId") REFERENCES "Ride"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RideCancellationFee" ADD CONSTRAINT "RideCancellationFee_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RideCancellationFee" ADD CONSTRAINT "RideCancellationFee_sourceRidePaymentId_fkey" FOREIGN KEY ("sourceRidePaymentId") REFERENCES "RidePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
