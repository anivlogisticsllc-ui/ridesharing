// Option A: exact processor cost, no platform fee. Read-only calculation;
// this is not a payout allocation or a live Stripe verification.
export type CompensationState = "CALCULATED" | "PAYMENT_PENDING" | "PROCESSOR_FEE_PENDING" | "WAIVED" | "REVIEW_REQUIRED";
export type CancellationCompensationAmounts = {
  state: CompensationState;
  feeAmountCents: number;
  processorFeeCents: number | null;
  netAmountCents: number | null;
  payoutWeekKey?: string | null;
  payoutState?: "UNALLOCATED" | "RESERVED" | "PAID" | "REVIEW_REQUIRED";
};
export type CancellationCompensationRow = CancellationCompensationAmounts & {
  rideId: string;
  cancelledAt: string;
  originCity: string;
  destinationCity: string;
  originalPaymentType: string;
  reconciledAt: string | null;
};

type Evidence = {
  status: string; feeAmountCents: number; currency: string;
  platformFeeCents: number; processorFeeCents: number | null;
  capturedAmountCents: number | null; refundedAmountCents: number;
  capturedAt: Date | null; reconciledAt: Date | null;
  stripeChargeId: string | null; stripeBalanceTransactionId: string | null;
  driverNetCents: number | null; reviewReason: string | null;
  identityVerified: boolean; paymentIdentityVerified: boolean;
};
export function calculateCancellationCompensation(f: Evidence): CancellationCompensationAmounts {
  const result = (state: CompensationState, processorFeeCents: number | null = null, netAmountCents: number | null = null) =>
    ({ state, feeAmountCents: f.feeAmountCents, processorFeeCents, netAmountCents });
  if (!f.identityVerified || f.currency !== "usd" || f.feeAmountCents !== 300 || f.platformFeeCents !== 0 ||
      f.refundedAmountCents !== 0 || f.driverNetCents !== null || f.status === "CONFIRMED" || f.reviewReason && f.status === "CAPTURED_FEE_PENDING") return result("REVIEW_REQUIRED");
  const noRecordedCapture = (f.capturedAmountCents === null || f.capturedAmountCents === 0) && !f.capturedAt &&
    !f.stripeChargeId && f.processorFeeCents === null && !f.stripeBalanceTransactionId;
  if (f.status === "WAIVED") return noRecordedCapture ? result("WAIVED", null, 0) : result("REVIEW_REQUIRED");
  if (["PENDING", "PROCESSING", "FAILED"].includes(f.status) && noRecordedCapture) return result("PAYMENT_PENDING");
  if (f.status !== "CAPTURED_FEE_PENDING" || f.capturedAmountCents !== 300 || !f.capturedAt || !f.reconciledAt ||
      !f.stripeChargeId?.startsWith("ch_") || !f.paymentIdentityVerified) return result("REVIEW_REQUIRED");
  if (f.processorFeeCents === null && !f.stripeBalanceTransactionId) return result("PROCESSOR_FEE_PENDING");
  if (f.processorFeeCents === null || !Number.isSafeInteger(f.processorFeeCents) || f.processorFeeCents < 0 ||
      f.processorFeeCents > f.feeAmountCents || !f.stripeBalanceTransactionId?.startsWith("txn_")) return result("REVIEW_REQUIRED");
  return result("CALCULATED", f.processorFeeCents, f.feeAmountCents - f.processorFeeCents);
}

// Confirmed, reconciled local earnings only; pending, waived and ambiguous
// amounts are not included. A paid allocation remains earned income.
export function cancellationEarningsCents(rows: readonly (CancellationCompensationAmounts | null | undefined)[]): number {
  return rows.reduce((sum, row) => {
    const net = row?.netAmountCents;
    return row?.state === "CALCULATED" && typeof net === "number" &&
      Number.isSafeInteger(net) && net >= 0 && net <= row.feeAmountCents
      ? sum + net : sum;
  }, 0);
}

export function cancellationCompensationLabel(state: CompensationState): string {
  switch (state) {
    case "CALCULATED": return "Cancellation earnings confirmed (recorded)";
    case "PAYMENT_PENDING": return "Awaiting cancellation payment";
    case "PROCESSOR_FEE_PENDING": return "Payment recorded; awaiting verified processor fee";
    case "WAIVED": return "Fee waived; no earnings";
    default: return "Cancellation payment requires review";
  }
}
