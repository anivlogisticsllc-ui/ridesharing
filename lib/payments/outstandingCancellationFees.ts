// Server-side only. Keep enforcing outstanding obligations even with collection disabled.
import type { Prisma } from "@prisma/client";

export async function lockCancellationRider(tx: Prisma.TransactionClient, riderId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "User" WHERE "id" = ${riderId} FOR UPDATE
  `;
  if (rows.length !== 1) throw new Error("Rider account not found.");
}

export type CancellationBalanceRow = {
  status: string; feeAmountCents: number; capturedAmountCents: number | null;
  refundedAmountCents: number; capturedAt: Date | null; reconciledAt: Date | null;
  stripeChargeId: string | null;
};

export function isCancellationFeeResolved(f: CancellationBalanceRow): boolean {
  if (f.status === "WAIVED") return true; // Audited Admin waiver is distinct from payment.
  return (f.status === "CAPTURED_FEE_PENDING" || f.status === "CONFIRMED") &&
    f.feeAmountCents === 300 && f.capturedAmountCents === f.feeAmountCents &&
    f.refundedAmountCents === 0 && !!f.capturedAt && !!f.reconciledAt && !!f.stripeChargeId;
}

export async function readOutstandingCancellationFees(db: Pick<Prisma.TransactionClient, "rideCancellationFee">, riderId: string) {
  const rows = await db.rideCancellationFee.findMany({ where: { riderId }, select: {
    id: true, status: true, feeAmountCents: true, capturedAmountCents: true,
    refundedAmountCents: true, capturedAt: true, reconciledAt: true, stripeChargeId: true,
  } });
  const unresolved = rows.filter(f => !isCancellationFeeResolved(f));
  return { blocked: unresolved.length > 0, unresolvedCount: unresolved.length,
    // Not an amount to charge. An uncertain/refunded payment requires verification first.
    underReview: unresolved.some(f => f.status === "REVIEW_REQUIRED" || f.status === "PARTIALLY_REFUNDED" || f.status === "REFUNDED"),
  };
}
export const OUTSTANDING_CANCELLATION_MESSAGE = "A previous cancellation fee is unresolved. Verify payment status or contact support to resolve it before requesting another ride.";
