CREATE TABLE "RideCancellationAdminAction" (
    "id" TEXT NOT NULL,
    "feeId" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "beforeStatus" TEXT NOT NULL,
    "afterStatus" TEXT,
    "outcome" TEXT NOT NULL DEFAULT 'REQUESTED',
    "evidence" JSONB NOT NULL,
    "result" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "RideCancellationAdminAction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RideCancellationAdminAction_feeId_createdAt_idx" ON "RideCancellationAdminAction"("feeId", "createdAt");
ALTER TABLE "RideCancellationAdminAction" ADD CONSTRAINT "RideCancellationAdminAction_feeId_fkey" FOREIGN KEY ("feeId") REFERENCES "RideCancellationFee"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
