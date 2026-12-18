// Local database evidence only; not a live Stripe status check.
export function isRecordedUncapturedAuthorizationCancellation(p: {
  status: string;
  provider: string;
  paymentType: string | null;
  amountCents: number;
  currency: string;
  stripePaymentIntentId: string | null;
  stripeChargeId: string | null;
  canceledAt: Date | null;
  capturedAt: Date | null;
  tipSelectedAt: Date | null;
  tipChargedAt: Date | null;
  tipAmountCents: number | null;
  refunds: readonly unknown[];
  disputes: readonly unknown[];
}): boolean {
  return (
    p.status === "CANCELED" &&
    p.provider === "STRIPE" && p.paymentType === "CARD" &&
    Number.isSafeInteger(p.amountCents) && p.amountCents > 0 &&
    p.currency.toLowerCase() === "usd" &&
    Boolean(p.stripePaymentIntentId) && Boolean(p.canceledAt) &&
    !p.capturedAt && !p.stripeChargeId &&
    !p.tipSelectedAt && !p.tipChargedAt && (p.tipAmountCents ?? 0) === 0 &&
    p.refunds.length === 0 && p.disputes.length === 0
  );
}
