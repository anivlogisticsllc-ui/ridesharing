import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { finalizeExpiredRidePayment } from "./finalizeExpiredRidePayment";
import { reconcileSucceededCardPayment } from "./captureFinalCardPayment";
import { recordRideCardFee } from "./recordRideCardFee";
import { timeoutCutoff, tipWindowMs } from "./rideTimeout";

export async function processOne(id: string, cutoff: Date, apply: boolean, closedFailed = false): Promise<string> {
  const p = await prisma.ridePayment.findUnique({
    where: { id },
    include: { ride: { include: { bookings: true } }, refunds: true, disputes: true, cancellationFee: true },
  });
  if (!p || !p.stripePaymentIntentId || p.provider !== "STRIPE" || p.paymentType !== "CARD" ||
      p.currency.toLowerCase() !== "usd" || p.capturedAt ||
      p.cancellationFee || p.refunds.length || p.disputes.length ||
      !(["AUTHORIZED","PENDING","CANCELED","FAILED"] as string[]).includes(p.status)) return "SKIPPED";
  const ride = p.ride;
  const at = ride.tripCompletedAt;
  if (!at || at < cutoff || ride.status !== "COMPLETED" || !ride.driverId ||
      !p.tipEligibleUntil || p.tipEligibleUntil.getTime() !== at.getTime() + tipWindowMs ||
      p.tipEligibleUntil.getTime() > Date.now()) return "SKIPPED";
  const bookings = ride.bookings.filter(b => b.riderId === p.riderId && b.status === "COMPLETED");
  const b = bookings[0];
  if (bookings.length !== 1 || !b || b.paymentType !== "CARD" || b.originalPaymentType === "CASH" ||
      b.cashNotPaidAt || b.fallbackCardChargedAt || (b.stripePaymentIntentId && b.stripePaymentIntentId !== p.stripePaymentIntentId) ||
      !p.finalAmountCents || p.finalAmountCents <= 0 || p.finalAmountCents !== b.finalAmountCents ||
      p.finalAmountCents !== ride.usageFareCents ||
      await prisma.ridePayment.count({where:{rideId:p.rideId}}) !== 1 ||
      await prisma.rideCancellationFee.count({where:{rideId:p.rideId}})) return "REVIEW_LOCAL";
  const pi = await stripe.paymentIntents.retrieve(p.stripePaymentIntentId,
    {expand:["latest_charge"]}, {timeout:5000, maxNetworkRetries:0});
  const ch = pi.latest_charge;
  const customer = typeof pi.customer === "string" ? pi.customer : pi.customer?.id;
  if (pi.livemode || pi.id !== p.stripePaymentIntentId || pi.capture_method !== "manual" ||
      pi.amount !== p.amountCents || pi.currency !== "usd" || pi.metadata.kind !== "ride_authorization" ||
      pi.metadata.rideId !== p.rideId || pi.metadata.riderId !== p.riderId || pi.metadata.bookingId !== b.id ||
      (pi.metadata.driverId && pi.metadata.driverId !== ride.driverId) ||
      (p.stripeCustomerId && customer !== p.stripeCustomerId) ||
      !ch || typeof ch === "string" || ch.livemode || ch.payment_intent !== pi.id ||
      ch.disputed || (p.stripeChargeId && p.stripeChargeId !== ch.id))
    return "REVIEW_IDENTITY";
  // Stripe can represent an uncollected authorization release as a full refund.
  // Never extend this exception to partial releases or previously captured funds.
  if (ch.refunded || ch.amount_refunded) {
    const releasedHold = pi.status === "canceled" && pi.amount_received === 0 &&
      pi.amount_capturable === 0 && ch.captured === false && ch.amount_captured === 0 &&
      ch.amount === pi.amount && ch.currency === pi.currency && ch.refunded === true &&
      ch.amount_refunded === pi.amount && pi.amount > 0;
    if (!releasedHold) return "REVIEW_REFUND";
  }
  const activation = Date.parse(process.env.HDRIVEN_RECOVERY_TEST_FROM ?? "");
  const recoveryEnabled = Number.isFinite(activation) && at.getTime() >= activation;
  if (pi.status === "requires_payment_method" && !pi.amount_received && !pi.amount_capturable &&
      !ch.captured && ch.amount_captured === 0 && pi.last_payment_error) {
    if (!recoveryEnabled || closedFailed || p.tipChargedAt || p.stripeTipChargeId ||
        p.tipStatus === "SUCCEEDED") return "REVIEW_REQUIRED";
    if (!apply) return "WOULD_CLOSE_FAILED";
    // A failed intent can still be reused. Require confirmed cancellation before opening a balance.
    await stripe.paymentIntents.cancel(pi.id, {}, {idempotencyKey:"close_failed_"+id});
    return processOne(id,cutoff,true,true);
  }
  if (pi.status !== "canceled" && (p.canceledAt || p.failedAt || p.status === "CANCELED" || p.status === "FAILED"))
    return "REVIEW_LOCAL";
  if (pi.status === "succeeded") {
    if (!apply) return "WOULD_RECONCILE";
    const result = await reconcileSucceededCardPayment(pi);
    if (!result?.ok) return "REVIEW_CAPTURE";
    await recordRideCardFee(pi.id);
    return "RECONCILED";
  }
  if (pi.status === "processing") return "PROCESSING";
  if (ch.captured || ch.amount_captured !== 0 || pi.amount_received !== 0) return "REVIEW_CAPTURE";
  if (pi.status === "canceled") {
    if (!recoveryEnabled) return "REVIEW_CANCELED";
    if (!pi.canceled_at || pi.amount_capturable !== 0 || p.tipChargedAt || p.stripeTipChargeId ||
        p.tipStatus === "SUCCEEDED") return "REVIEW_CANCELED";
    if (["fraudulent","duplicate","requested_by_customer"].includes(pi.cancellation_reason ?? ""))
      return "REVIEW_CANCELED";
    if (!apply) return "WOULD_SYNC_CANCEL";
    const fareCents = p.finalAmountCents;
    const canceledAt = new Date(pi.canceled_at * 1000);
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${p.riderId} FOR UPDATE`;
      if (await tx.fareRecovery.findUnique({where:{rideId:p.rideId}})) return "SKIPPED";
      if (await tx.ridePayment.count({where:{rideId:p.rideId}}) !== 1 ||
          await tx.transaction.count({where:{rideId:p.rideId}})) return "REVIEW_LOCAL";
      const changed = await tx.ridePayment.updateMany({
        where:{ id, updatedAt:p.updatedAt, status:p.status, stripePaymentIntentId:pi.id,
          capturedAt:null, refunds:{none:{}}, disputes:{none:{}}, cancellationFee:null,
          ride:{status:"COMPLETED"} },
        data:{ status:"CANCELED", canceledAt,
          tipStatus:p.tipStatus === "PENDING" ? "FAILED" : "SKIPPED" },
      });
      if (!changed.count) return "SKIPPED";
      await tx.fareRecovery.create({data:{rideId:p.rideId,riderId:p.riderId,sourceId:id,fareCents}});
      return "UNCOLLECTED";
    });
  }
  if (p.tipStatus === "PENDING") {
    if (!p.tipSelectedAt || !p.tipPercent || ![10, 15, 20].includes(p.tipPercent) ||
        !p.tipAmountCents || p.tipAmountCents !== Math.round(p.finalAmountCents * p.tipPercent / 100))
      return "REVIEW_TIP";
  } else if (p.tipAmountCents || p.tipSelectedAt || p.tipPercent) return "REVIEW_TIP";
  // Only drop a selected tip if the original authorization could NEVER cover it.
  // The shared capture function rejects that total before calling Stripe.
  if (pi.status === "requires_capture" && p.tipStatus === "PENDING" &&
      p.tipAmountCents && p.tipAmountCents > 0 && !p.tipChargedAt && !p.stripeTipChargeId &&
      pi.amount_capturable === pi.amount && pi.amount >= p.finalAmountCents &&
      pi.amount < p.finalAmountCents + p.tipAmountCents) {
    if (!apply) return "WOULD_CAPTURE_FARE_ONLY";
    const claim = await prisma.ridePayment.updateMany({
      where: {id, updatedAt:p.updatedAt, stripePaymentIntentId:pi.id, status:p.status,
        capturedAt:null, canceledAt:null, tipStatus:"PENDING", tipAmountCents:p.tipAmountCents,
        refunds:{none:{}}, disputes:{none:{}}, cancellationFee:null},
      data: {tipStatus:"SKIPPED", tipAmountCents:0, tipPercent:null, tipSelectedAt:null, tipSkippedAt:new Date()},
    });
    if (!claim.count) return "SKIPPED";
    console.info("RIDE_TIP_EXCEEDS_HOLD", id, p.tipAmountCents);
    return processOne(id, cutoff, true);
  }
  if (pi.status !== "requires_capture" || pi.amount_capturable < p.finalAmountCents + (p.tipAmountCents ?? 0) ||
      (p.tipStatus === "ELIGIBLE" && (p.tipAmountCents || p.tipSelectedAt)) ||
      p.tipChargedAt || p.stripeTipChargeId) return "REVIEW_AUTHORIZATION";
  if (!apply) return "WOULD_FINALIZE";
  const result = await finalizeExpiredRidePayment({ paymentId:id, activationCutoff:cutoff, expectedIntentId: pi.id, expectedUpdatedAt: p.updatedAt });
  return result.outcome;
}

export async function runRideTimeouts(apply: boolean) {
  const cutoff = timeoutCutoff();
  if (!cutoff || cutoff.getTime() > Date.now()) throw Error("Invalid or future sandbox cutoff");
  const now = new Date();
  const rows = await prisma.ridePayment.findMany({
    where:{ provider:"STRIPE", paymentType:"CARD", capturedAt:null, recoverySource:null,
      status:{in:["AUTHORIZED","PENDING","FAILED","CANCELED"]}, tipStatus:{in:["ELIGIBLE","SKIPPED","PENDING"]},
      tipEligibleUntil:{lte:now}, ride:{status:"COMPLETED",tripCompletedAt:{gte:cutoff,lte:now}} },
    orderBy:{tipEligibleUntil:"asc"},select:{id:true},
  });
  for (const row of rows) {
    try { console.log(row.id, await processOne(row.id, cutoff, apply)); }
    catch { console.error(row.id, "ERROR_RETRY"); }
  }
  return rows.length;
}
