CREATE TABLE "RideCancellationPayoutAllocation" (
    "id" TEXT NOT NULL,
    "feeId" TEXT NOT NULL,
    "payoutId" TEXT NOT NULL,
    "netAmountCents" INTEGER NOT NULL,
    "processorFeeCents" INTEGER NOT NULL,
    "stripeChargeId" TEXT NOT NULL,
    "stripeBalanceTransactionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "RideCancellationPayoutAllocation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RideCancellationPayoutAllocation_feeId_key" ON "RideCancellationPayoutAllocation"("feeId");
CREATE UNIQUE INDEX "RideCancellationPayoutAllocation_stripeChargeId_key" ON "RideCancellationPayoutAllocation"("stripeChargeId");
CREATE UNIQUE INDEX "RideCancellationPayoutAllocation_stripeBalanceTransactionId_key" ON "RideCancellationPayoutAllocation"("stripeBalanceTransactionId");
CREATE INDEX "RideCancellationPayoutAllocation_payoutId_idx" ON "RideCancellationPayoutAllocation"("payoutId");
ALTER TABLE "RideCancellationPayoutAllocation" ADD CONSTRAINT "RideCancellationPayoutAllocation_feeId_fkey" FOREIGN KEY ("feeId") REFERENCES "RideCancellationFee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RideCancellationPayoutAllocation" ADD CONSTRAINT "RideCancellationPayoutAllocation_payoutId_fkey" FOREIGN KEY ("payoutId") REFERENCES "Payout"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
