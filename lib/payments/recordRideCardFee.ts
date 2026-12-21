import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";

export function classifyCardFee(charge: Stripe.Charge, intentId: string, chargeId: string, total: number) {
  const intent = typeof charge.payment_intent === "string" ? charge.payment_intent : charge.payment_intent?.id;
  if (intent !== intentId || charge.id !== chargeId || !chargeId.startsWith("ch_") ||
      !charge.paid || !charge.captured || charge.status !== "succeeded" ||
      charge.currency !== "usd" || charge.amount_captured !== total || total <= 0 ||
      charge.disputed || charge.amount_refunded || charge.refunded) return "REVIEW";
  const bt = charge.balance_transaction;
  if (!bt || typeof bt === "string") return "PENDING";
  const source = typeof bt.source === "string" ? bt.source : bt.source?.id;
  if (source !== chargeId || !bt.id.startsWith("txn_") || bt.currency !== "usd" ||
      bt.amount !== total || !Number.isSafeInteger(bt.fee) || bt.fee < 0 ||
      bt.fee > total || bt.net !== total - bt.fee) return "REVIEW";
  return { cardFeeCents: bt.fee, cardBalanceTxnId: bt.id };
}

// Only new ordinary captures explicitly marked PENDING can be updated.
// Claim the evidence and reconcile the original capture in one transaction.
export async function recordRideCardFee(intentId: string) {
  const p = await prisma.ridePayment.findUnique({
    where: { stripePaymentIntentId: intentId },
    select: { rideId: true, ride: { select: { driverId: true, deductCardFee: true, usageFeeCents: true } }, id: true, cardFeeState: true, stripeChargeId: true, finalAmountCents: true },
  });
  if (p?.cardFeeState !== "PENDING" || !p.stripeChargeId || !p.finalAmountCents) return;
  const charge = await stripe.charges.retrieve(p.stripeChargeId, { expand: ["balance_transaction"] },
    { timeout: 2000, maxNetworkRetries: 0 });
  const evidence = classifyCardFee(charge, intentId, p.stripeChargeId, p.finalAmountCents);
  if (evidence === "PENDING") return;
  const gross = p.finalAmountCents;
  await prisma.$transaction(async tx => {
    const claimed = await tx.ridePayment.updateMany({
      where: {
        id: p.id, stripePaymentIntentId: intentId, stripeChargeId: p.stripeChargeId,
        finalAmountCents: p.finalAmountCents, cardFeeState: "PENDING",
        provider: "STRIPE", paymentType: "CARD", status: "SUCCEEDED",
        capturedAt: { not: null }, refunds: { none: {} }, disputes: { none: {} },
        ride: { status: "COMPLETED", usagePolicy: { not: null } },
      },
      data: evidence === "REVIEW" ? { cardFeeState: "REVIEW" } :
        { ...evidence, cardFeeState: "VERIFIED", cardFeeVerifiedAt: new Date() },
    });
    if (!claimed.count || evidence === "REVIEW" || !p.ride.deductCardFee) return;
    const { driverId, usageFeeCents } = p.ride;
    if (!driverId || usageFeeCents == null) throw Error("Missing ride fee snapshot");
    const before = gross - usageFeeCents;
    if (evidence.cardFeeCents > before) return; // Verified but held for review.
    const updated = await tx.transaction.updateMany({
      where: { rideId: p.rideId, driverId, status: "COMPLETED", grossAmountCents: gross,
        serviceFeeCents: usageFeeCents, netAmountCents: before },
      data: { netAmountCents: before - evidence.cardFeeCents },
    });
    if (updated.count !== 1) throw Error("Card transaction requires reconciliation");
  });
}
