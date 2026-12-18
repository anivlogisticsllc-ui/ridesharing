CREATE TABLE "RideCancellationRecoveryAttempt" (
    "id" TEXT NOT NULL,
    "feeId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "stripeCustomerId" TEXT NOT NULL,
    "stripePaymentMethodId" TEXT NOT NULL,
    "stripePaymentIntentId" TEXT,
    "stripeChargeId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PREPARED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "RideCancellationRecoveryAttempt_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RideCancellationRecoveryAttempt_requestId_key" ON "RideCancellationRecoveryAttempt"("requestId");
CREATE UNIQUE INDEX "RideCancellationRecoveryAttempt_stripePaymentIntentId_key" ON "RideCancellationRecoveryAttempt"("stripePaymentIntentId");
CREATE UNIQUE INDEX "RideCancellationRecoveryAttempt_stripeChargeId_key" ON "RideCancellationRecoveryAttempt"("stripeChargeId");
CREATE INDEX "RideCancellationRecoveryAttempt_feeId_createdAt_idx" ON "RideCancellationRecoveryAttempt"("feeId", "createdAt");
ALTER TABLE "RideCancellationRecoveryAttempt" ADD CONSTRAINT "RideCancellationRecoveryAttempt_feeId_fkey" FOREIGN KEY ("feeId") REFERENCES "RideCancellationFee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
