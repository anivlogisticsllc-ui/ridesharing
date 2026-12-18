import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { CARD_CANCELLATION_POLICY_VERSION, UNIFIED_CANCELLATION_POLICY_VERSION } from "@/lib/payments/rideCancellationBookingDisclosure";
import { calculateCancellationCompensation, type CancellationCompensationRow } from "./cancellationCompensation";

// Do not expose Stripe IDs, rider identity, or Admin audit contents to drivers.
export async function readDriverCancellationCompensation(driverId: string, db: Prisma.TransactionClient = prisma): Promise<CancellationCompensationRow[]> {
  const fees = await db.rideCancellationFee.findMany({
    where: { driverId, ride: { driverId } },
    orderBy: [{ cancelledAt: "desc" }, { id: "desc" }],
    include: {
      ride: { include: { meter: { select: { id: true } }, bookings: { select: { id: true } } } },
      booking: true,
      sourceRidePayment: { include: { refunds: { select: { id: true }, take: 1 }, disputes: { select: { id: true }, take: 1 } } },
      recoveryAttempts: true,
      adminActions: { where: { outcome: "REQUESTED" }, select: { id: true }, take: 1 },
    },
  });
  if (!fees.length) return [];
  const rideIds = fees.map(f => f.rideId);
  const [payments, transactions] = await Promise.all([
    db.ridePayment.findMany({ where: { rideId: { in: rideIds } }, select: { id: true, rideId: true } }),
    db.transaction.findMany({ where: { rideId: { in: rideIds } }, select: { rideId: true } }),
  ]);
  const paymentCounts = new Map<string, number>();
  for (const p of payments) paymentCounts.set(p.rideId, (paymentCounts.get(p.rideId) ?? 0) + 1);
  const transactionRides = new Set(transactions.map(t => t.rideId));
  return fees.map(f => {
    const r = f.ride, b = f.booking, p = f.sourceRidePayment;
    const card = f.originalPaymentType === "CARD";
    const identityVerified = r.driverId === driverId && r.riderId === f.riderId && r.status === "CANCELLED" &&
      !r.tripStartedAt && !r.tripCompletedAt && !r.meter && r.cancelledAt?.getTime() === f.cancelledAt.getTime() &&
      f.previousRideStatus === "ACCEPTED" && r.bookings.length === 1 && r.bookings[0].id === b.id &&
      b.rideId === r.id && b.riderId === f.riderId && b.status === "CANCELLED" && b.paymentType === f.originalPaymentType &&
      (f.policyVersion === UNIFIED_CANCELLATION_POLICY_VERSION || card && f.policyVersion === CARD_CANCELLATION_POLICY_VERSION) &&
      (!b.originalPaymentType || b.originalPaymentType === f.originalPaymentType) &&
      b.cancellationFeePolicyVersion === f.policyVersion && b.cancellationFeeDisclosedCents === 300 &&
      b.cancellationFeePolicyAcceptedAt?.getTime() === f.policyAcceptedAt.getTime() && f.policyAcceptedAt <= f.cancelledAt &&
      !transactionRides.has(r.id) && !f.adminActions.length;
    const succeeded = f.recoveryAttempts.filter(a => a.status === "SUCCEEDED");
    const originalMatches = card ? !!p && paymentCounts.get(r.id) === 1 && p.riderId === f.riderId && p.rideId === r.id &&
      p.provider === "STRIPE" && p.paymentType === "CARD" && p.currency.toLowerCase() === "usd" &&
      !!f.stripePaymentIntentId && p.stripePaymentIntentId === f.stripePaymentIntentId &&
      (!b.stripePaymentIntentId || b.stripePaymentIntentId === f.stripePaymentIntentId) && !p.refunds.length && !p.disputes.length &&
      p.tipStatus === "NOT_OFFERED" && !p.tipSelectedAt && !p.tipChargedAt && !(p.tipAmountCents ?? 0)
      : f.originalPaymentType === "CASH" && !p && !paymentCounts.get(r.id) && !b.stripePaymentIntentId;
    const recoveryMatches = succeeded.length === 1 && succeeded[0].stripeChargeId === f.stripeChargeId &&
      !!succeeded[0].stripePaymentIntentId && succeeded[0].stripePaymentIntentId !== f.stripePaymentIntentId &&
      succeeded[0].amountCents === 300 && succeeded[0].currency === "usd" &&
      f.recoveryAttempts.every(a => a === succeeded[0] || a.status === "CANCELED" && !!a.stripePaymentIntentId && !a.stripeChargeId) &&
      (!card || !!p && p.status === "CANCELED" && !!p.canceledAt && !p.capturedAt && !p.stripeChargeId);
    const initialMatches = !f.recoveryAttempts.length && !!f.stripePaymentIntentId &&
      (!card || !!p && p.status === "CANCELLATION_FEE_CAPTURED" && !!p.capturedAt && p.stripeChargeId === f.stripeChargeId);
    return {
      ...calculateCancellationCompensation({ ...f, identityVerified, paymentIdentityVerified: originalMatches && (initialMatches || recoveryMatches) }),
      rideId: r.id, cancelledAt: f.cancelledAt.toISOString(), originCity: r.originCity ?? "", destinationCity: r.destinationCity ?? "",
      originalPaymentType: f.originalPaymentType, reconciledAt: f.reconciledAt?.toISOString() ?? null,
    };
  });
}
