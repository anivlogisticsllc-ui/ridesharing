import type { Prisma } from "@prisma/client";
import { isRecordedUncapturedAuthorizationCancellation } from "./recordedAuthorizationCancellation";

// Read-only local records. Do not infer live Stripe authorization or payout status.
export const adminRidePaymentSelect = {
  id: true,
  rideId: true,
  riderId: true,
  provider: true,
  paymentType: true,
  status: true,
  currency: true,
  amountCents: true,
  baseAmountCents: true,
  discountCents: true,
  finalAmountCents: true,
  idempotencyKey: true,
  stripePaymentIntentId: true,
  stripeChargeId: true,
  authorizedAt: true,
  capturedAt: true,
  canceledAt: true,
  failedAt: true,
  createdAt: true,
  updatedAt: true,
  tipStatus: true,
  tipAmountCents: true,
  tipPercent: true,
  tipEligibleUntil: true,
  tipSelectedAt: true,
  tipSkippedAt: true,
  tipChargedAt: true,
  refunds: { select: { id: true, amountCents: true, currency: true, status: true, providerRef: true, processorFeeLostCents: true, createdAt: true } },
  disputes: { select: { id: true, status: true } },
} satisfies Prisma.RidePaymentSelect;

type Payment = Prisma.RidePaymentGetPayload<{ select: typeof adminRidePaymentSelect }>;

export function isAwaitingDriverAuthorization(
  ride: {
    status?: string | null;
    driver?: { id: string } | null;
    latestBooking?: {
      status?: string | null;
      paymentType?: string | null;
      stripePaymentIntentId?: string | null;
    } | null;
  } | null | undefined
): boolean {
  return (
    ride?.status === "OPEN" &&
    !ride.driver &&
    ride.latestBooking?.status === "PENDING" &&
    ride.latestBooking?.paymentType === "CARD" &&
    !ride.latestBooking?.stripePaymentIntentId
  );
}

// A normal no-payment cancellation can only be classified from the available
// local references. Never claim a live Stripe search was performed.
export function cancelledRideWithoutPaymentRecord(ride: {
  status: string;
  driver: { id: string } | null;
  tripStartedAt: string | null;
  tripCompletedAt: string | null;
  bookingCount: number;
  payments: readonly unknown[];
  latestBooking: {
    status: string;
    paymentType: string | null;
    originalPaymentType?: string | null;
    stripePaymentIntentId?: string | null;
    stripePaymentIntentStatus?: string | null;
    fallbackCardChargedAt?: string | null;
    cashNotPaidAt?: string | null;
    cashDiscountRevokedAt?: string | null;
  } | null;
}): "CARD" | "CASH" | null {
  const b = ride.latestBooking;
  if (ride.status !== "CANCELLED" || ride.tripStartedAt || ride.tripCompletedAt ||
      ride.bookingCount !== 1 || ride.payments.length !== 0 || !b ||
      b.status !== "CANCELLED" || b.stripePaymentIntentId || b.stripePaymentIntentStatus ||
      b.fallbackCardChargedAt || b.cashNotPaidAt || b.cashDiscountRevokedAt) return null;
  if (b.paymentType === "CARD" && !ride.driver && b.originalPaymentType !== "CASH") return "CARD";
  if (b.paymentType === "CASH" && b.originalPaymentType !== "CARD") return "CASH";
  return null;
}

export type AdminPaymentState = "AUTHORIZED" | "AWAITING_TIP" | "UNCAPTURED" | "CAPTURED" | "REFUNDED" | "FAILED" | "CANCELED" | "REVIEW" | "OTHER";

const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
const nonnegative = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

export function shapeAdminRidePayment(p: Payment, rideStatus: string, now = new Date()) {
  const stripeCard = p.provider === "STRIPE" && p.paymentType === "CARD";
  const cashPayment =
    p.provider === "CASH" && p.paymentType === "CASH";
  const status = String(p.status);
  const isOpen = status === "AUTHORIZED" || status === "PENDING";
  const recordedCancellation = isRecordedUncapturedAuthorizationCancellation(p);
  const fallback = p.idempotencyKey?.startsWith("fallback_card:") === true;
  const captureEvidence = Boolean(p.capturedAt && p.stripeChargeId && p.stripePaymentIntentId);
  const refundRecorded = status === "REFUNDED" || p.refunds.some(r => String(r.status) === "SUCCEEDED");
  const hasRefundOrDispute = p.refunds.length > 0 || p.disputes.length > 0;
  const deadlineExpired = p.tipEligibleUntil !== null && p.tipEligibleUntil <= now;
  // For the normal capture flow finalAmountCents becomes fare + tip after capture.
  // Only show an inferred captured total when recorded capture evidence exists.
  const capturedAmountCents = !stripeCard ? null :
    captureEvidence && (status === "SUCCEEDED" || status === "REFUNDED") && positive(p.finalAmountCents) && positive(p.amountCents) && p.finalAmountCents <= p.amountCents
      ? p.finalAmountCents
      : isOpen && !p.capturedAt && !p.stripeChargeId ? 0 : null;
  let state: AdminPaymentState = "OTHER";
  if (stripeCard) {
    if (status === "CANCELED" || status === "CANCELLED") state = recordedCancellation ? "CANCELED" : "REVIEW";
    else if (refundRecorded) state = "REFUNDED";
    else if (hasRefundOrDispute) state = "REVIEW";
    else if (status === "CANCELLATION_FEE_CAPTURED" && rideStatus === "CANCELLED" && captureEvidence) state = "OTHER"; // Separate cancellation fee record owns capture accounting.
    else if (status === "FAILED") state = "FAILED";
    else if (status === "SUCCEEDED") state = capturedAmountCents !== null ? "CAPTURED" : "REVIEW";
    else if (isOpen && (p.capturedAt || p.stripeChargeId || !p.stripePaymentIntentId)) state = "REVIEW";
    else if (isOpen && rideStatus === "COMPLETED") state = p.tipStatus === "ELIGIBLE" && p.tipEligibleUntil && !deadlineExpired ? "AWAITING_TIP" : "UNCAPTURED";
    else if (
      isOpen &&
      (rideStatus === "CANCELLED" || rideStatus === "CANCELED")
    ) {
      state = "REVIEW";
    }
    else if (status === "AUTHORIZED") state = "AUTHORIZED";
    else state = "REVIEW";
  }
  const baseFare = positive(p.baseAmountCents) && nonnegative(p.discountCents) && p.baseAmountCents > p.discountCents
    ? p.baseAmountCents - p.discountCents : null;
  const finalFareCents = rideStatus === "COMPLETED" ? baseFare ?? (isOpen && positive(p.finalAmountCents) ? p.finalAmountCents : null) : null;
  return {
    ...p,
    state,
    stripeCard,
    cashPayment,
    amountLabel: cashPayment
      ? "Recorded cash amount"
      : !stripeCard
        ? "Recorded payment amount"
        : fallback
          ? "Fallback charge"
          : recordedCancellation || status === "AUTHORIZED" ||
              p.idempotencyKey?.startsWith("ride_auth:")
            ? "Pre-authorized"
            : "Recorded card amount",
    finalFareCents,
    capturedAmountCents,
    deadlineExpired,
    // This is not the weekly payout calculator. Never assert eligibility from a capture alone.
    payoutNote: status === "CANCELLATION_FEE_CAPTURED" ? "Not a completed fare; see cancellation fee record" : cashPayment
      ? status === "SUCCEEDED"
        ? "Cash collected directly; no bank payout"
        : "Cash payment requires review"
      : !stripeCard ? "Not a Stripe card payment" :
      state === "UNCAPTURED" || state === "AWAITING_TIP" || state === "AUTHORIZED" ? "Not eligible: card capture not confirmed" :
      state === "CANCELED" ? "Not eligible: authorization cancelled; no capture recorded" :
      state === "CAPTURED" ? "Check driver payout ledger" : "Not confirmed eligible; review payout ledger",
    authorizedAt: p.authorizedAt?.toISOString() ?? null,
    capturedAt: p.capturedAt?.toISOString() ?? null,
    canceledAt: p.canceledAt?.toISOString() ?? null,
    failedAt: p.failedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    tipEligibleUntil: p.tipEligibleUntil?.toISOString() ?? null,
    tipSelectedAt: p.tipSelectedAt?.toISOString() ?? null,
    tipSkippedAt: p.tipSkippedAt?.toISOString() ?? null,
    tipChargedAt: p.tipChargedAt?.toISOString() ?? null,
    refunds: p.refunds.map(r => ({ ...r, createdAt: r.createdAt.toISOString() })),
  };
}

export type AdminRidePayment = ReturnType<typeof shapeAdminRidePayment>;

export const adminPaymentStateLabels: Record<AdminPaymentState, string> = {
  AUTHORIZED: "Authorized",
  AWAITING_TIP: "Awaiting tip",
  UNCAPTURED: "Uncaptured",
  CAPTURED: "Captured (recorded)",
  REFUNDED: "Refunded (recorded)",
  FAILED: "Failed",
  CANCELED: "Authorization cancelled (recorded)",
  REVIEW: "Requires review",
  OTHER: "Other",
};
