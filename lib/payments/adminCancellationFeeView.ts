import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { isCancellationFeeResolved, readOutstandingCancellationFees } from "./outstandingCancellationFees";

const select = {
  id: true, rideId: true, riderId: true, driverId: true, bookingId: true,
  status: true, feeAmountCents: true, currency: true, originalPaymentType: true,
  cancelledAt: true, policyVersion: true, policyAcceptedAt: true,
  capturedAmountCents: true, refundedAmountCents: true, platformFeeCents: true,
  processorFeeCents: true, driverNetCents: true, capturedAt: true, reconciledAt: true,
  stripePaymentIntentId: true, stripeChargeId: true, stripeBalanceTransactionId: true,
  sourceRidePaymentId: true, reviewReason: true, updatedAt: true,
  recoveryAttempts: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: {
    id: true, status: true, amountCents: true, currency: true, stripePaymentIntentId: true,
    stripeChargeId: true, createdAt: true, updatedAt: true,
  } },
  adminActions: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50, select: {
    id: true, adminId: true, action: true, reason: true, beforeStatus: true, afterStatus: true,
    outcome: true, createdAt: true, completedAt: true, evidence: true, result: true,
  } },
} satisfies Prisma.RideCancellationFeeSelect;
export async function readAdminCancellationFeeView(rideId: string) {
  const fee = await prisma.rideCancellationFee.findUnique({ where: { rideId }, select });
  if (!fee) return null;
  const balance = await readOutstandingCancellationFees(prisma, fee.riderId);
  return { ...fee, resolved: isCancellationFeeResolved(fee), riderBlocked: balance.blocked,
    unresolvedCount: balance.unresolvedCount };
}
