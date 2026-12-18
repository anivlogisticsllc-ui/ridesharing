// Server only. Sandbox CARD and CASH cancellation collection; no driver payout or normal fare ledger writes.
import { BookingStatus, PaymentType, RidePaymentStatus, RideStatus, TipStatus, type Prisma } from "@prisma/client";
import type Stripe from "stripe";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { getBookingCancellationPolicy, CARD_CANCELLATION_POLICY_VERSION, UNIFIED_CANCELLATION_POLICY_VERSION } from "./rideCancellationBookingDisclosure";
import { evaluateRideCancellationFeeCandidate } from "./evaluateRideCancellationFeeCandidate";
import { lockCancellationRider } from "./outstandingCancellationFees";
import { buildRiderCancellationQuote } from "@/lib/rides/riderCancellationQuote";

type LockedRide = { id: string; riderId: string | null; driverId: string | null; status: string;
  tripStartedAt: Date | null; tripCompletedAt: Date | null };
const options = { timeout: 5000, maxNetworkRetries: 0 };
const referenceId = (value: string | { id: string } | null | undefined) =>
  typeof value === "string" ? value : value?.id ?? null;

// All callers must hold the Ride lock. A quote is not permission to capture.
export async function planRideCancellation(tx: Prisma.TransactionClient, ride: LockedRide,
  riderId: string, bookingId: string) {
  const quote = buildRiderCancellationQuote(ride, bookingId);
  const policy = getBookingCancellationPolicy();
  if (!quote || !policy.enabled || ride.status !== "ACCEPTED") return { quote, fee: null };
  const [bookings, payments, existingFee, meter] = await Promise.all([
    tx.booking.findMany({ where: { rideId: ride.id } }),
    tx.ridePayment.findMany({ where: { rideId: ride.id }, include: {
      refunds: { take: 1, select: { id: true } }, disputes: { take: 1, select: { id: true } },
    } }),
    tx.rideCancellationFee.findUnique({ where: { rideId: ride.id }, select: { id: true } }),
    tx.rideMeter.findUnique({ where: { rideId: ride.id }, select: { id: true } }),
  ]);
  const now = new Date();
  const b = bookings[0], p = payments[0];
  // Honor original CARD-only consent, never upgrade a legacy CASH booking.
  const version = b?.paymentType === PaymentType.CARD && b.cancellationFeePolicyVersion === CARD_CANCELLATION_POLICY_VERSION
    ? CARD_CANCELLATION_POLICY_VERSION : policy.version;
  const candidate = evaluateRideCancellationFeeCandidate({ env: process.env, actorUserId: riderId,
    riderId, now, expectedPolicyVersion: version, existingFeeRecord: !!existingFee, ride, bookings });
  if (candidate.state !== "CANDIDATE" || candidate.feeAmountCents !== 300 || ride.riderId !== riderId || meter ||
      bookings.length !== 1 || !b || (bookingId !== b.id && bookingId !== `ride-${ride.id}`)) return { quote, fee: null };
  const card = candidate.originalPaymentType === "CARD";
  // Reserve even when collection cannot proceed. Never silently waive an agreed fee because the card is invalid.
  const safeSource = card && payments.length === 1 && p && p.riderId === riderId &&
    p.provider === "STRIPE" && p.paymentType === PaymentType.CARD && !!p.stripePaymentIntentId &&
    (!b.stripePaymentIntentId || b.stripePaymentIntentId === p.stripePaymentIntentId) ? p : null;
  return { quote: { ...quote, feeAmountCents: 300 as const, policyVersion: version }, fee: {
    rideId: ride.id, bookingId: b.id, riderId, driverId: candidate.driverId,
    sourceRidePaymentId: safeSource?.id ?? null, previousRideStatus: RideStatus.ACCEPTED,
    originalPaymentType: card ? PaymentType.CARD : PaymentType.CASH, policyVersion: candidate.policyVersion,
    policyAcceptedAt: new Date(candidate.policyAcceptedAt), feeAmountCents: 300,
    currency: "usd", platformFeeCents: 0, idempotencyKey: `ride_cancellation_fee:${ride.id}`,
    stripePaymentIntentId: safeSource?.stripePaymentIntentId ?? null,
  } };
}

// Committed fee row is the durable ownership marker, BEFORE external capture.
// The source payment stays linked and its original estimate is not overwritten.
async function withFeeLock<T>(piId: string, run: (tx: Prisma.TransactionClient, id: string) => Promise<T>): Promise<T | null> {
  const initial = await prisma.rideCancellationFee.findUnique({ where: { stripePaymentIntentId: piId }, select: { id: true, rideId: true, riderId: true } });
  if (!initial) return null;
  return withReservationLock(initial, run);
}

async function withReservationLock<T>(initial: { id: string; rideId: string; riderId: string }, run: (tx: Prisma.TransactionClient, id: string) => Promise<T>): Promise<T> {
  return prisma.$transaction(async tx => {
    await lockCancellationRider(tx, initial.riderId);
    const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Ride" WHERE "id" = ${initial.rideId} FOR UPDATE`;
    if (!locked.length) throw new Error("Cancellation fee ride missing");
    return run(tx, initial.id);
  }, { maxWait: 5000, timeout: 25000 });
}

async function readFee(tx: Prisma.TransactionClient, id: string) {
  const fee = await tx.rideCancellationFee.findUniqueOrThrow({ where: { id }, include: {
    ride: { include: { meter: { select: { id: true } }, bookings: { select: { id: true, riderId: true, status: true, paymentType: true, cancellationFeePolicyVersion: true, cancellationFeeDisclosedCents: true, cancellationFeePolicyAcceptedAt: true, stripePaymentIntentId: true } } } },
    sourceRidePayment: { include: { refunds: { take: 1, select: { id: true } }, disputes: { take: 1, select: { id: true } } } },
  } });
  return fee;
}
type Fee = Awaited<ReturnType<typeof readFee>>;
function identityMatches(f: Fee, pi: Stripe.PaymentIntent) {
  const p = f.sourceRidePayment;
  const b = f.ride.bookings[0];
  return !!p && f.originalPaymentType === PaymentType.CARD && f.feeAmountCents === 300 &&
    f.currency === "usd" && f.previousRideStatus === RideStatus.ACCEPTED &&
    f.ride.status === RideStatus.CANCELLED && !f.ride.tripStartedAt && !f.ride.tripCompletedAt && !f.ride.meter &&
    f.ride.cancelledAt?.getTime() === f.cancelledAt.getTime() && f.ride.driverId === f.driverId &&
    f.ride.riderId === f.riderId && f.ride.bookings.length === 1 && b?.id === f.bookingId &&
    b.riderId === f.riderId && b.status === BookingStatus.CANCELLED && b.paymentType === PaymentType.CARD &&
    p.rideId === f.rideId && p.riderId === f.riderId && p.provider === "STRIPE" &&
    p.paymentType === PaymentType.CARD && p.currency.toLowerCase() === "usd" &&
    pi.id === f.stripePaymentIntentId && p.stripePaymentIntentId === pi.id && !pi.livemode &&
    pi.capture_method === "manual" && pi.currency === "usd" && pi.amount === p.amountCents &&
    pi.metadata.kind === "ride_authorization" && pi.metadata.rideId === f.rideId &&
    pi.metadata.bookingId === f.bookingId && pi.metadata.riderId === f.riderId &&
    (!pi.metadata.driverId || pi.metadata.driverId === f.driverId) &&
    (!p.stripeCustomerId || referenceId(pi.customer) === p.stripeCustomerId);
}
async function review(tx: Prisma.TransactionClient, id: string, reason: string) {
  const current = await tx.rideCancellationFee.findUniqueOrThrow({ where: { id }, select: { status: true, reviewReason: true } });
  if (current.status === "WAIVED" || (current.status === "REVIEW_REQUIRED" && current.reviewReason && !recoverableReasons.has(current.reviewReason))) {
    return { state: "REVIEW_REQUIRED" as const, reason: current.reviewReason ?? reason };
  }
  await tx.rideCancellationFee.update({ where: { id }, data: { status: "REVIEW_REQUIRED", reviewReason: reason } });
  return { state: "REVIEW_REQUIRED" as const, reason };
}
const retrieve = (id: string) => stripe.paymentIntents.retrieve(id, { expand: ["latest_charge.balance_transaction"] }, options);

async function reconcile(tx: Prisma.TransactionClient, f: Fee, pi: Stripe.PaymentIntent, exceptionEvent = false) {
  if (f.status === "WAIVED") return { state: "REVIEW_REQUIRED" as const, reason: "FEE_ALREADY_WAIVED" };
  if (f.originalPaymentType === PaymentType.CASH) return reconcileCash(tx, f, pi, exceptionEvent);
  if (!identityMatches(f, pi)) return review(tx, f.id, "CANCELLATION_PAYMENT_IDENTITY_MISMATCH");
  const charge = pi.latest_charge;
  if (pi.status !== "succeeded" || pi.amount_received !== 300 || pi.amount_capturable !== 0 ||
      !charge || typeof charge === "string" || !charge.captured || charge.amount_captured !== 300 ||
      charge.currency !== "usd" || charge.livemode || referenceId(charge.payment_intent) !== pi.id) {
    return review(tx, f.id, "CANCELLATION_CAPTURE_NOT_CONFIRMED");
  }
  const p = f.sourceRidePayment!;
  if (p.status !== RidePaymentStatus.AUTHORIZED && p.status !== RidePaymentStatus.CANCELLATION_FEE_CAPTURED) {
    return review(tx, f.id, "CANCELLATION_SOURCE_STATUS_CHANGED");
  }
  if (p.stripeChargeId && p.stripeChargeId !== charge.id) return review(tx, f.id, "CANCELLATION_SOURCE_CHARGE_CHANGED");
  const balance = charge.balance_transaction;
  const verifiedFee = balance && typeof balance !== "string" && balance.currency === "usd" && balance.amount === 300 &&
    Number.isSafeInteger(balance.fee) && balance.fee >= 0 && balance.net === 300 - balance.fee &&
    referenceId(balance.source) === charge.id ? balance : null;
  const now = new Date(); // observation time, not an invented Stripe capture timestamp
  await tx.ridePayment.update({ where: { id: p.id }, data: {
    status: RidePaymentStatus.CANCELLATION_FEE_CAPTURED, capturedAt: p.capturedAt ?? now, stripeChargeId: charge.id,
  } });
  const hasException = exceptionEvent || charge.disputed || charge.refunded || charge.amount_refunded > 0 || p.refunds.length > 0 || p.disputes.length > 0;
  // No payout eligibility or fee-allocation decision here. Keep prior exceptions sticky.
  const stickyReview = f.status === "REVIEW_REQUIRED" && !recoverableReasons.has(f.reviewReason ?? "");
  await tx.rideCancellationFee.update({ where: { id: f.id }, data: {
    capturedAmountCents: 300, capturedAt: f.capturedAt ?? now, stripeChargeId: charge.id,
    refundedAmountCents: charge.amount_refunded, reconciledAt: now,
    ...(verifiedFee ? { processorFeeCents: verifiedFee.fee, stripeBalanceTransactionId: verifiedFee.id } : {}),
    status: hasException || stickyReview ? "REVIEW_REQUIRED" : f.status === "CONFIRMED" ? "CONFIRMED" : "CAPTURED_FEE_PENDING",
    reviewReason: hasException ? "CANCELLATION_REFUND_OR_DISPUTE_REVIEW" : stickyReview ? f.reviewReason : null,
  } });
  return hasException || stickyReview ? { state: "REVIEW_REQUIRED" as const, reason: "CANCELLATION_REQUIRES_REVIEW" } : { state: "FEE_CAPTURED" as const };
}

// Called only by a fresh rider cancellation after the fee row and ride commit.
// No scheduler, automatic replay capture, new authorization, refund or transfer.
export async function collectCardCancellationFee(piId: string) {
  try {
    const result = await withFeeLock(piId, async (tx, id) => {
      const f = await readFee(tx, id);
      if (f.status !== "PENDING") return { state: "REVIEW_REQUIRED" as const, reason: "FEE_ALREADY_PROCESSED_OR_UNCERTAIN" };
      if (!getBookingCancellationPolicy().enabled) return review(tx, id, "COLLECTION_DISABLED_AFTER_CANCELLATION");
      let pi = await retrieve(piId);
      const p = f.sourceRidePayment;
      const charge = pi.latest_charge;
      if (!identityMatches(f, pi) || !p || p.status !== RidePaymentStatus.AUTHORIZED || p.capturedAt || p.canceledAt ||
          p.stripeChargeId || p.refunds.length || p.disputes.length || p.tipStatus !== TipStatus.NOT_OFFERED ||
          p.tipSelectedAt || p.tipChargedAt || (p.tipAmountCents ?? 0) !== 0 ||
          pi.status !== "requires_capture" || pi.amount_received !== 0 || pi.amount_capturable !== p.amountCents ||
          pi.amount_capturable < 300 || !charge || typeof charge === "string" || charge.captured ||
          charge.amount_captured !== 0 || charge.disputed || charge.refunded || charge.amount_refunded !== 0) {
        return review(tx, id, "CANCELLATION_AUTHORIZATION_NOT_SAFE_TO_CAPTURE");
      }
      try {
        // Stripe's default final capture releases the remaining authorization.
        await stripe.paymentIntents.capture(piId, { amount_to_capture: 300 }, { ...options, idempotencyKey: f.idempotencyKey });
      } catch {
        // The response may have been lost. Do not initiate another capture or release.
      }
      pi = await retrieve(piId);
      return reconcile(tx, f, pi);
    });
    return result ?? { state: "REVIEW_REQUIRED" as const, reason: "FEE_RECORD_MISSING" };
  } catch (error) {
    console.error("[card cancellation] capture or reconciliation requires review", { piId, error });
    // Durable PENDING row still exists if database unavailable. Webhook may reconcile.
    try { await withFeeLock(piId, async (tx, id) => {
      const f = await readFee(tx, id);
      if (f.status === "PENDING") await review(tx, id, "CANCELLATION_CAPTURE_OR_RECONCILIATION_FAILED");
    }); } catch { /* keep committed fee row for manual reconciliation */ }
    return { state: "REVIEW_REQUIRED" as const, reason: "CANCELLATION_CAPTURE_OR_RECONCILIATION_FAILED" };
  }
}

// Webhook-only read/reconcile: never initiates a financial operation. Return true
// to prevent the normal fare/refund handler from consuming a cancellation capture.
export async function reconcileCardCancellationEvent(piId: string, exceptionEvent = false): Promise<boolean> {
  if (await reconcileRecoveryEvent(piId, exceptionEvent)) return true;
  const handled = await withFeeLock(piId, async (tx, id) => {
    const f = await readFee(tx, id);
    const pi = await retrieve(piId);
    if (await tx.rideCancellationRecoveryAttempt.count({ where: { feeId: id } })) {
      // Original PI was retired before replacement; never overwrite the effective charge.
      if (pi.status !== "canceled" || !zeroCapture(pi) || exceptionEvent) await review(tx, id, "RECOVERY_ORIGINAL_PAYMENT_CONFLICT");
      return true;
    }
    if (pi.status === "succeeded") await reconcile(tx, f, pi, exceptionEvent);
    else if (pi.status === "canceled") await review(tx, id, "CANCELLATION_AUTHORIZATION_CANCELED_WITHOUT_CAPTURE");
    else await review(tx, id, "CANCELLATION_CAPTURE_NOT_CONFIRMED");
    return true;
  });
  return handled === true;
}

// CASH charges are independent of ordinary ride payments. The original fare and CASH discount remain untouched.
function cashRideMatches(f: Fee) {
  const b = f.ride.bookings[0];
  return f.originalPaymentType === PaymentType.CASH && f.policyVersion === UNIFIED_CANCELLATION_POLICY_VERSION &&
    f.sourceRidePaymentId === null && f.feeAmountCents === 300 && f.currency === "usd" &&
    f.previousRideStatus === RideStatus.ACCEPTED && f.ride.status === RideStatus.CANCELLED &&
    !f.ride.tripStartedAt && !f.ride.tripCompletedAt && !f.ride.meter &&
    f.ride.cancelledAt?.getTime() === f.cancelledAt.getTime() && f.ride.driverId === f.driverId &&
    f.ride.riderId === f.riderId && f.ride.bookings.length === 1 && b?.id === f.bookingId &&
    b.riderId === f.riderId && b.status === BookingStatus.CANCELLED && b.paymentType === PaymentType.CASH;
}
function cashIntentMatches(f: Fee, pi: Stripe.PaymentIntent, customerId: string | null) {
  return cashRideMatches(f) && !!customerId && referenceId(pi.customer) === customerId &&
    !pi.livemode && pi.id === f.stripePaymentIntentId && pi.currency === "usd" && pi.amount === 300 &&
    pi.capture_method === "automatic" && pi.metadata.kind === "ride_cancellation_fee" &&
    pi.metadata.feeId === f.id && pi.metadata.rideId === f.rideId && pi.metadata.bookingId === f.bookingId &&
    pi.metadata.riderId === f.riderId && pi.metadata.driverId === f.driverId;
}
async function reconcileCash(tx: Prisma.TransactionClient, f: Fee, pi: Stripe.PaymentIntent, exceptionEvent: boolean) {
  const user = await tx.user.findUnique({ where: { id: f.riderId }, select: { stripeCustomerId: true } });
  if (!cashIntentMatches(f, pi, user?.stripeCustomerId ?? null)) return review(tx, f.id, "CASH_CANCELLATION_IDENTITY_MISMATCH");
  const charge = pi.latest_charge;
  if (pi.status !== "succeeded" || pi.amount_received !== 300 || pi.amount_capturable !== 0 ||
      !charge || typeof charge === "string" || !charge.captured || charge.amount_captured !== 300 ||
      charge.currency !== "usd" || charge.livemode || referenceId(charge.payment_intent) !== pi.id ||
      referenceId(charge.customer) !== user?.stripeCustomerId || (f.stripeChargeId && f.stripeChargeId !== charge.id)) {
    return review(tx, f.id, "CANCELLATION_CAPTURE_NOT_CONFIRMED");
  }
  const balance = charge.balance_transaction;
  const verifiedFee = balance && typeof balance !== "string" && balance.currency === "usd" && balance.amount === 300 &&
    Number.isSafeInteger(balance.fee) && balance.fee >= 0 && balance.net === 300 - balance.fee &&
    referenceId(balance.source) === charge.id ? balance : null;
  const exception = exceptionEvent || charge.disputed || charge.refunded || charge.amount_refunded > 0;
  const sticky = f.status === "REVIEW_REQUIRED" && !recoverableReasons.has(f.reviewReason ?? "");
  const now = new Date();
  await tx.rideCancellationFee.update({ where: { id: f.id }, data: {
    capturedAmountCents: 300, capturedAt: f.capturedAt ?? now, stripeChargeId: charge.id,
    refundedAmountCents: charge.amount_refunded, reconciledAt: now,
    ...(verifiedFee ? { processorFeeCents: verifiedFee.fee, stripeBalanceTransactionId: verifiedFee.id } : {}),
    status: exception || sticky ? "REVIEW_REQUIRED" : f.status === "CONFIRMED" ? "CONFIRMED" : "CAPTURED_FEE_PENDING",
    reviewReason: exception ? "CANCELLATION_REFUND_OR_DISPUTE_REVIEW" : sticky ? f.reviewReason : null,
  } });
  return exception || sticky ? { state: "REVIEW_REQUIRED" as const, reason: "CANCELLATION_REQUIRES_REVIEW" } : { state: "FEE_CAPTURED" as const };
}

// Only called after a fresh cancellation committed its fee reservation. Never re-charge on replay.
export async function collectReservedCancellationFee(rideId: string) {
  try {
    const initial = await prisma.rideCancellationFee.findUnique({ where: { rideId }, select: { id: true, rideId: true, riderId: true, originalPaymentType: true, stripePaymentIntentId: true } });
    if (!initial) return { state: "REVIEW_REQUIRED" as const, reason: "FEE_RECORD_MISSING" };
    if (initial.originalPaymentType === PaymentType.CARD && initial.stripePaymentIntentId) {
      return collectCardCancellationFee(initial.stripePaymentIntentId);
    }
    // Phase 1 creates ONLY an unconfirmed intent; persist its ID before any charge.
    const prepared = await withReservationLock(initial, async (tx, id) => {
      const f = await readFee(tx, id);
      if (f.status !== "PENDING") return { ok: false as const, reason: "FEE_ALREADY_PROCESSED_OR_UNCERTAIN" };
      if (!getBookingCancellationPolicy().enabled || !cashRideMatches(f)) {
        return { ok: false as const, reason: (await review(tx, id, "CANCELLATION_COLLECTION_NOT_SAFE")).reason };
      }
      if (f.stripePaymentIntentId || await tx.ridePayment.count({ where: { rideId } })) {
        return { ok: false as const, reason: (await review(tx, id, "CASH_CANCELLATION_UNEXPECTED_PAYMENT")).reason };
      }
      const rider = await tx.user.findUnique({ where: { id: f.riderId }, select: {
        stripeCustomerId: true, stripeDefaultPaymentId: true,
        paymentMethods: { where: { isDefault: true }, orderBy: { updatedAt: "desc" }, take: 1, select: { stripePaymentMethodId: true } },
      } });
      const customerId = rider?.stripeCustomerId;
      const pmId = rider?.paymentMethods[0]?.stripePaymentMethodId || rider?.stripeDefaultPaymentId;
      if (!customerId || !pmId) return { ok: false as const, reason: (await review(tx, id, "CANCELLATION_SAVED_CARD_MISSING")).reason };
      const pm = await stripe.paymentMethods.retrieve(pmId, {}, options);
      if (pm.type !== "card" || referenceId(pm.customer) !== customerId) {
        return { ok: false as const, reason: (await review(tx, id, "CANCELLATION_SAVED_CARD_MISMATCH")).reason };
      }
      const pi = await stripe.paymentIntents.create({ amount: 300, currency: "usd", customer: customerId,
        payment_method: pmId, payment_method_types: ["card"], capture_method: "automatic", confirm: false,
        metadata: { kind: "ride_cancellation_fee", feeId: f.id, rideId: f.rideId, bookingId: f.bookingId,
          riderId: f.riderId, driverId: f.driverId },
      }, { ...options, idempotencyKey: `${f.idempotencyKey}:create` });
      if (pi.livemode || pi.status !== "requires_confirmation" || pi.amount_received !== 0 ||
          !cashIntentMatches({ ...f, stripePaymentIntentId: pi.id }, pi, customerId) || referenceId(pi.payment_method) !== pmId) {
        return { ok: false as const, reason: (await review(tx, id, "CANCELLATION_INTENT_PREPARATION_MISMATCH")).reason };
      }
      await tx.rideCancellationFee.update({ where: { id }, data: { stripePaymentIntentId: pi.id, status: "PROCESSING" } });
      return { ok: true as const, piId: pi.id, pmId, customerId };
    });
    if (!prepared.ok) return { state: "REVIEW_REQUIRED" as const, reason: prepared.reason };
    // Phase 2 confirms only the durably linked intent. A lost response is reconciled, never blindly charged again.
    return await withReservationLock(initial, async (tx, id) => {
      const f = await readFee(tx, id);
      let pi = await retrieve(prepared.piId);
      if (pi.status === "succeeded") return reconcile(tx, f, pi);
      if (f.status !== "PROCESSING" || !getBookingCancellationPolicy().enabled ||
          !cashIntentMatches(f, pi, prepared.customerId) || pi.status !== "requires_confirmation" ||
          pi.amount_received !== 0 || referenceId(pi.payment_method) !== prepared.pmId) {
        return review(tx, id, "CANCELLATION_COLLECTION_NOT_SAFE");
      }
      try { await stripe.paymentIntents.confirm(pi.id, { off_session: true }, { ...options, idempotencyKey: `${f.idempotencyKey}:confirm` }); }
      catch { /* response may have been lost; retrieve the actual result */ }
      pi = await retrieve(pi.id);
      return reconcile(tx, f, pi);
    });
  } catch (error) {
    console.error("[cancellation fee] collection requires reconciliation", { rideId, error });
    try { await prisma.rideCancellationFee.updateMany({ where: { rideId, status: { in: ["PENDING", "PROCESSING"] } }, data: {
      status: "REVIEW_REQUIRED", reviewReason: "CANCELLATION_CAPTURE_OR_RECONCILIATION_FAILED",
    } }); } catch { /* committed obligation still blocks new rides */ }
    return { state: "REVIEW_REQUIRED" as const, reason: "CANCELLATION_CAPTURE_OR_RECONCILIATION_FAILED" };
  }
}

// Rider-triggered verification only: never create, confirm, capture, cancel or retry a payment.
// Limit to the rider's new-policy reservations, with the PI already recorded durably.
export async function verifyRiderCancellationPayments(riderId: string) {
  if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) throw new Error("Sandbox required");
  const rows = await prisma.rideCancellationFee.findMany({ where: {
    riderId, policyVersion: { in: [UNIFIED_CANCELLATION_POLICY_VERSION, CARD_CANCELLATION_POLICY_VERSION] },
    status: { in: ["PENDING", "PROCESSING", "REVIEW_REQUIRED", "FAILED"] },
  }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, rideId: true, riderId: true } });
  for (const initial of rows) {
    await withReservationLock(initial, async (tx, id) => {
      const f = await readFee(tx, id);
      if (f.riderId !== riderId || f.status === "WAIVED") return;
      const attempts = await tx.rideCancellationRecoveryAttempt.findMany({ where: { feeId: id, status: { not: "CANCELED" } }, take: 2 });
      if (attempts.length > 1) { await review(tx, id, "MULTIPLE_RECOVERY_ATTEMPTS_REQUIRE_REVIEW"); return; }
      const a = attempts[0];
      if (a?.stripePaymentIntentId) await reconcileRecovery(tx, f, a, await retrieve(a.stripePaymentIntentId));
      if (await tx.rideCancellationRecoveryAttempt.count({ where: { feeId: id } })) return;
      if (!f.stripePaymentIntentId) return;
      const pi = await retrieve(f.stripePaymentIntentId);
      if (pi.status === "succeeded") await reconcile(tx, f, pi);
      else if (pi.status === "canceled" && zeroCapture(pi)) await review(tx, id, "CANCELLATION_AUTHORIZATION_CANCELED_WITHOUT_CAPTURE");
    });
  }
}

// Explicit rider recovery. A replacement attempt never replaces the original PI.
// Only the effective successful charge/balance reference is stored on the fee.
// Downstream accounting must use the successful recovery attempt, if present.
const recoverableReasons = new Set([
  "CANCELLATION_CAPTURE_NOT_CONFIRMED", "CANCELLATION_CAPTURE_OR_RECONCILIATION_FAILED",
  "CANCELLATION_AUTHORIZATION_CANCELED_WITHOUT_CAPTURE", "CANCELLATION_AUTHORIZATION_NOT_SAFE_TO_CAPTURE",
  "CANCELLATION_SAVED_CARD_MISSING", "CANCELLATION_SAVED_CARD_MISMATCH",
  "RECOVERY_PAYMENT_NOT_CONFIRMED", "COLLECTION_DISABLED_AFTER_CANCELLATION",
]);
export function canOfferCancellationRecovery(f: { status: string; reviewReason: string | null; capturedAmountCents: number | null; refundedAmountCents: number }) {
  return !f.capturedAmountCents && !f.refundedAmountCents &&
    (f.status === "FAILED" || (f.status === "REVIEW_REQUIRED" && recoverableReasons.has(f.reviewReason ?? "")));
}
function cancellationConsentMatches(f: Fee) {
  return f.feeAmountCents === 300 && f.currency === "usd" &&
    f.previousRideStatus === RideStatus.ACCEPTED && f.ride.status === RideStatus.CANCELLED &&
    !f.ride.tripStartedAt && !f.ride.tripCompletedAt && !f.ride.meter &&
    f.ride.riderId === f.riderId && f.ride.driverId === f.driverId &&
    f.ride.cancelledAt?.getTime() === f.cancelledAt.getTime() && f.ride.bookings.length === 1 &&
    f.ride.bookings[0].id === f.bookingId && f.ride.bookings[0].riderId === f.riderId &&
    f.ride.bookings[0].status === BookingStatus.CANCELLED && f.ride.bookings[0].paymentType === f.originalPaymentType &&
    f.ride.bookings[0].cancellationFeePolicyVersion === f.policyVersion && f.ride.bookings[0].cancellationFeeDisclosedCents === 300 &&
    f.ride.bookings[0].cancellationFeePolicyAcceptedAt?.getTime() === f.policyAcceptedAt.getTime() &&
    (f.policyVersion === UNIFIED_CANCELLATION_POLICY_VERSION ||
      (f.policyVersion === CARD_CANCELLATION_POLICY_VERSION && f.originalPaymentType === PaymentType.CARD)) &&
    f.policyAcceptedAt <= f.cancelledAt;
}
function recoveryAllowed(f: Fee) {
  return cancellationConsentMatches(f) &&
    !f.capturedAmountCents && !f.capturedAt && !f.stripeChargeId && !f.refundedAmountCents &&
    canOfferCancellationRecovery(f);
}
function zeroCapture(pi: Stripe.PaymentIntent) {
  const c = pi.latest_charge;
  return !pi.livemode && pi.amount_received === 0 && typeof c !== "string" &&
    (!c || (!c.captured && c.amount_captured === 0 && !c.disputed && !c.refunded && c.amount_refunded === 0));
}
async function retireUnpaidIntent(pi: Stripe.PaymentIntent, key: string, allowAuthorization = false) {
  if (!zeroCapture(pi)) return false;
  if (pi.status === "canceled") return pi.amount_capturable === 0;
  if (!["requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status) && !(allowAuthorization && pi.status === "requires_capture")) return false;
  try { await stripe.paymentIntents.cancel(pi.id, {}, { ...options, idempotencyKey: key }); } catch { /* verify actual outcome */ }
  const current = await retrieve(pi.id);
  return current.status === "canceled" && current.amount_capturable === 0 && zeroCapture(current);
}
async function recoveryAttempt(tx: Prisma.TransactionClient, id: string) {
  return tx.rideCancellationRecoveryAttempt.findUniqueOrThrow({ where: { id } });
}
type RecoveryAttempt = Awaited<ReturnType<typeof recoveryAttempt>>;
function recoveryIntentMatches(f: Fee, a: RecoveryAttempt, pi: Stripe.PaymentIntent) {
  return a.feeId === f.id && a.amountCents === 300 && a.currency === "usd" &&
    pi.id === a.stripePaymentIntentId && !pi.livemode && pi.amount === 300 && pi.currency === "usd" &&
    pi.capture_method === "automatic" && referenceId(pi.customer) === a.stripeCustomerId &&
    (referenceId(pi.payment_method) === a.stripePaymentMethodId ||
      (["requires_payment_method", "canceled"].includes(pi.status) && !pi.payment_method)) &&
    pi.metadata.kind === "ride_cancellation_recovery" && pi.metadata.feeId === f.id &&
    pi.metadata.attemptId === a.id && pi.metadata.rideId === f.rideId && pi.metadata.bookingId === f.bookingId &&
    pi.metadata.riderId === f.riderId && pi.metadata.driverId === f.driverId;
}
async function reconcileRecovery(tx: Prisma.TransactionClient, f: Fee, a: RecoveryAttempt, pi: Stripe.PaymentIntent, exception = false) {
  if (!recoveryIntentMatches(f, a, pi)) {
    await review(tx, f.id, "RECOVERY_IDENTITY_MISMATCH"); return false;
  }
  const c = pi.latest_charge;
  if (pi.status !== "succeeded") {
    if (a.status === "SUCCEEDED") { await review(tx, f.id, "RECOVERY_PAYMENT_STATE_CHANGED"); return false; }
    await tx.rideCancellationRecoveryAttempt.update({ where: { id: a.id }, data: {
      status: pi.status === "canceled" && zeroCapture(pi) ? "CANCELED" : "REVIEW_REQUIRED",
    } });
    // A delayed failure/cancel webhook from an older attempt cannot reblock a paid rider.
    if (!f.capturedAmountCents && f.status !== "WAIVED" && a.status !== "CANCELED") await review(tx, f.id, "RECOVERY_PAYMENT_NOT_CONFIRMED");
    return false;
  }
  if (!c || typeof c === "string" || !c.captured || c.amount_captured !== 300 || pi.amount_received !== 300 ||
      pi.amount_capturable !== 0 || c.currency !== "usd" || c.livemode || referenceId(c.payment_intent) !== pi.id ||
      referenceId(c.customer) !== a.stripeCustomerId || referenceId(pi.payment_method) !== a.stripePaymentMethodId ||
      (f.stripeChargeId && f.stripeChargeId !== c.id) || (a.stripeChargeId && a.stripeChargeId !== c.id) || f.status === "WAIVED") {
    await review(tx, f.id, "RECOVERY_CAPTURE_CONFLICT"); return false;
  }
  const b = c.balance_transaction;
  const balance = b && typeof b !== "string" && b.currency === "usd" && b.amount === 300 &&
    Number.isSafeInteger(b.fee) && b.fee >= 0 && b.net === 300 - b.fee && referenceId(b.source) === c.id ? b : null;
  const sticky = f.status === "REVIEW_REQUIRED" && !recoverableReasons.has(f.reviewReason ?? "");
  const hasException = exception || c.disputed || c.refunded || c.amount_refunded > 0;
  const now = new Date();
  await tx.rideCancellationRecoveryAttempt.update({ where: { id: a.id }, data: { status: "SUCCEEDED", stripeChargeId: c.id } });
  await tx.rideCancellationFee.update({ where: { id: f.id }, data: {
    capturedAmountCents: 300, capturedAt: f.capturedAt ?? now, reconciledAt: now, stripeChargeId: c.id,
    refundedAmountCents: c.amount_refunded,
    ...(balance ? { processorFeeCents: balance.fee, stripeBalanceTransactionId: balance.id } : {}),
    status: hasException || sticky ? "REVIEW_REQUIRED" : f.status === "CONFIRMED" ? "CONFIRMED" : "CAPTURED_FEE_PENDING",
    reviewReason: hasException ? "CANCELLATION_REFUND_OR_DISPUTE_REVIEW" : sticky ? f.reviewReason : null,
  } });
  return !hasException && !sticky;
}
async function reconcileRecoveryEvent(piId: string, exception: boolean) {
  const a = await prisma.rideCancellationRecoveryAttempt.findUnique({ where: { stripePaymentIntentId: piId }, include: {
    fee: { select: { id: true, rideId: true, riderId: true } },
  } });
  if (!a) return false;
  await withReservationLock(a.fee, async (tx, id) => {
    await reconcileRecovery(tx, await readFee(tx, id), await recoveryAttempt(tx, a.id), await retrieve(piId), exception);
  });
  return true;
}
// The request ID is one explicit rider consent, not an amount supplied by the client.
// A replacement PI is created unconfirmed, durably linked, then confirmed under the same locks.
export async function recoverRiderCancellationFee(riderId: string, feeId: string, requestId: string, cardId: string) {
  if (!getBookingCancellationPolicy().enabled) throw new Error("Cancellation collection is disabled.");
  const initial = await prisma.rideCancellationFee.findFirst({ where: { id: feeId, riderId }, select: { id: true, rideId: true, riderId: true } });
  if (!initial) throw new Error("Cancellation fee not found.");
  const prepared = await withReservationLock(initial, async (tx, id) => {
    const f = await readFee(tx, id);
    if (!recoveryAllowed(f)) return null;
    const prior = await tx.rideCancellationRecoveryAttempt.findMany({ where: { feeId: id }, orderBy: { createdAt: "desc" } });
    // An exact replay never starts a new charge. Do not reuse an attempt for another card or fee.
    if (await tx.rideCancellationRecoveryAttempt.findUnique({ where: { requestId } })) return null;
    const user = await tx.user.findUnique({ where: { id: riderId }, select: { stripeCustomerId: true,
      paymentMethods: { where: { isDefault: true }, select: { id: true, stripePaymentMethodId: true, last4: true } },
    } });
    const method = user?.paymentMethods.length === 1 ? user.paymentMethods[0] : null;
    if (!user?.stripeCustomerId || !method?.stripePaymentMethodId || method.id !== cardId) return null;
    const pm = await stripe.paymentMethods.retrieve(method.stripePaymentMethodId, {}, options);
    if (pm.type !== "card" || referenceId(pm.customer) !== user.stripeCustomerId || pm.card?.last4 !== method.last4) return null;
    // Only one nonterminal attempt is allowed; terminal attempts are immutable history.
    const unresolved = prior.filter(a => a.status !== "CANCELED");
    if (unresolved.length > 1) { await review(tx, id, "MULTIPLE_RECOVERY_ATTEMPTS_REQUIRE_REVIEW"); return null; }
    const old = unresolved[0];
    if (old) {
      if (old.stripePaymentIntentId) {
        const pi = await retrieve(old.stripePaymentIntentId);
        if (!recoveryIntentMatches(f, old, pi)) { await review(tx, id, "RECOVERY_IDENTITY_MISMATCH"); return null; }
        if (pi.status === "succeeded") { await reconcileRecovery(tx, f, old, pi); return null; }
        if (!await retireUnpaidIntent(pi, `cancel_recovery:${old.id}`)) return null;
      } else if (old.status !== "PREPARED") return null;
      // An unlinked PI can never have been confirmed by this service.
      await tx.rideCancellationRecoveryAttempt.update({ where: { id: old.id }, data: { status: "CANCELED" } });
    }
    if (f.stripePaymentIntentId) {
      let pi = await retrieve(f.stripePaymentIntentId);
      const p = f.sourceRidePayment;
      const user = await tx.user.findUnique({ where: { id: riderId }, select: { stripeCustomerId: true } });
      const card = f.originalPaymentType === PaymentType.CARD;
      if (card ? !identityMatches(f, pi) : !cashIntentMatches(f, pi, user?.stripeCustomerId ?? null)) {
        await review(tx, id, "RECOVERY_ORIGINAL_IDENTITY_MISMATCH"); return null;
      }
      if (prior.length && (pi.status !== "canceled" || !zeroCapture(pi))) { await review(tx, id, "RECOVERY_ORIGINAL_PAYMENT_CONFLICT"); return null; }
      if (pi.status === "succeeded") { await reconcile(tx, f, pi); return null; }
      if (card && (!p || p.capturedAt || p.stripeChargeId || p.refunds.length || p.disputes.length ||
          p.tipStatus !== TipStatus.NOT_OFFERED || p.tipSelectedAt || p.tipChargedAt || (p.tipAmountCents ?? 0) !== 0 ||
          !["AUTHORIZED", "CANCELED", "PENDING"].includes(p.status))) return null;
      if (card && p && pi.status === "requires_capture" && p.status === RidePaymentStatus.AUTHORIZED && !p.canceledAt &&
          zeroCapture(pi) && pi.latest_charge && pi.amount_capturable === p.amountCents && pi.amount_capturable >= 300) {
        // Explicit retry of the ORIGINAL operation, with its ORIGINAL idempotency key.
        try { await stripe.paymentIntents.capture(pi.id, { amount_to_capture: 300 }, { ...options, idempotencyKey: f.idempotencyKey }); } catch { /* retrieve before any further action */ }
        pi = await retrieve(pi.id);
        if (pi.status === "succeeded") { await reconcile(tx, f, pi); return null; }
        if (!identityMatches(f, pi) || !zeroCapture(pi)) return null;
      }
      // Only replace after Stripe proves the old intent terminal and uncaptured.
      const safeAuthorization = card && !!p && pi.status === "requires_capture" &&
        p.status === RidePaymentStatus.AUTHORIZED && !p.canceledAt && pi.amount_capturable === p.amountCents && !!pi.latest_charge;
      if (!await retireUnpaidIntent(pi, `${f.idempotencyKey}:retire`, safeAuthorization)) return null;
      if (card && p) await tx.ridePayment.update({ where: { id: p.id }, data: { status: RidePaymentStatus.CANCELED, canceledAt: p.canceledAt ?? new Date() } });
    } else {
      // Missing CARD authorization may hide an orphaned payment; never create a replacement automatically.
      if (!cashRideMatches(f) || await tx.ridePayment.count({ where: { rideId: f.rideId } })) return null;
    }
    const attempt = await tx.rideCancellationRecoveryAttempt.create({ data: { feeId: id, requestId, amountCents: 300, currency: "usd",
      stripeCustomerId: user.stripeCustomerId, stripePaymentMethodId: method.stripePaymentMethodId } });
    return attempt.id;
  });
  if (!prepared) return;
  const linked = await withReservationLock(initial, async (tx, id) => {
    const f = await readFee(tx, id), a = await recoveryAttempt(tx, prepared);
    if (!recoveryAllowed(f) || a.status !== "PREPARED" || a.stripePaymentIntentId || !getBookingCancellationPolicy().enabled) return false;
    const pi = await stripe.paymentIntents.create({ amount: 300, currency: "usd", customer: a.stripeCustomerId,
      payment_method: a.stripePaymentMethodId, payment_method_types: ["card"], capture_method: "automatic", confirm: false,
      metadata: { kind: "ride_cancellation_recovery", attemptId: a.id, feeId: id, rideId: f.rideId, bookingId: f.bookingId, riderId, driverId: f.driverId },
    }, { ...options, idempotencyKey: `recovery:${a.id}:create` });
    if (!recoveryIntentMatches(f, { ...a, stripePaymentIntentId: pi.id }, pi) || pi.status !== "requires_confirmation" || pi.amount_received !== 0) return false;
    await tx.rideCancellationRecoveryAttempt.update({ where: { id: a.id }, data: { stripePaymentIntentId: pi.id, status: "LINKED" } });
    return true;
  });
  if (!linked) return;
  await withReservationLock(initial, async (tx, id) => {
    const f = await readFee(tx, id), a = await recoveryAttempt(tx, prepared);
    if (!recoveryAllowed(f) || a.status !== "LINKED" || !a.stripePaymentIntentId || !getBookingCancellationPolicy().enabled) return;
    const rider = await tx.user.findUnique({ where: { id: riderId }, select: { stripeCustomerId: true, paymentMethods: { where: { isDefault: true }, select: { stripePaymentMethodId: true } } } });
    if (!rider || rider.stripeCustomerId !== a.stripeCustomerId || rider.paymentMethods.length !== 1 || rider.paymentMethods[0].stripePaymentMethodId !== a.stripePaymentMethodId) return;
    let pi = await retrieve(a.stripePaymentIntentId);
    if (!recoveryIntentMatches(f, a, pi)) { await review(tx, id, "RECOVERY_IDENTITY_MISMATCH"); return; }
    if (pi.status === "requires_confirmation" && zeroCapture(pi)) {
      // No automatic retry on an uncertain response. Cards requiring authentication remain unresolved.
      try { await stripe.paymentIntents.confirm(pi.id, { off_session: true }, { ...options, idempotencyKey: `recovery:${a.id}:confirm` }); } catch { /* verify */ }
      pi = await retrieve(pi.id);
    }
    await reconcileRecovery(tx, f, a, pi);
  });
}

// Admin cancellation resolution. Same rider -> ride locks as collection/recovery.
// Verification makes no Stripe or database writes. Reconciliation never captures.
// A confirmed waiver may retire verified unpaid intents, never refund or charge.
type AdminCancellationAction = "VERIFY" | "RECONCILE" | "WAIVE";
function adminSandboxOnly() {
  if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) throw new Error("Sandbox required.");
}
async function assertCancellationAdmin(tx: Prisma.TransactionClient, adminId: string) {
  const actor = await tx.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (actor?.role !== "ADMIN") throw new Error("Admin permission required.");
}
function adminIntentFacts(pi: Stripe.PaymentIntent, attemptId: string | null, matches: boolean) {
  const c = typeof pi.latest_charge === "string" ? null : pi.latest_charge;
  const balance = c && typeof c.balance_transaction !== "string" ? c.balance_transaction : null;
  return { paymentIntentId: pi.id, attemptId, identityVerified: matches, status: pi.status,
    amountCents: pi.amount, receivedCents: pi.amount_received, capturableCents: pi.amount_capturable,
    chargeId: c?.id ?? null, capturedCents: c?.amount_captured ?? null,
    refundedCents: c?.amount_refunded ?? null, disputed: c?.disputed ?? null,
    balanceTransactionId: balance?.id ?? null, processorFeeCents: balance?.fee ?? null };
}
function adminChargeMatches(pi: Stripe.PaymentIntent) {
  const c = pi.latest_charge;
  return typeof c !== "string" && (!c || (!c.livemode && c.currency === "usd" &&
    referenceId(c.payment_intent) === pi.id && referenceId(c.customer) === referenceId(pi.customer)));
}
function adminSuccessfulCapture(pi: Stripe.PaymentIntent) {
  const c = pi.latest_charge;
  return pi.status === "succeeded" && pi.amount_received === 300 && pi.amount_capturable === 0 &&
    !!c && typeof c !== "string" && c.captured && c.amount_captured === 300 &&
    !c.refunded && !c.disputed && c.amount_refunded === 0 && adminChargeMatches(pi);
}
function adminTerminalUnpaid(pi: Stripe.PaymentIntent) {
  return pi.status === "canceled" && pi.amount_capturable === 0 && zeroCapture(pi);
}
function adminRetirable(pi: Stripe.PaymentIntent, originalCard: boolean) {
  return adminTerminalUnpaid(pi) || (zeroCapture(pi) &&
    (["requires_payment_method", "requires_confirmation", "requires_action"].includes(pi.status) ||
      (originalCard && pi.status === "requires_capture" && pi.amount_capturable === pi.amount && !!pi.latest_charge)));
}
async function inspectAdminCancellation(tx: Prisma.TransactionClient, f: Fee) {
  const attempts = await tx.rideCancellationRecoveryAttempt.findMany({ where: { feeId: f.id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const p = f.sourceRidePayment, card = f.originalPaymentType === PaymentType.CARD;
  const user = await tx.user.findUnique({ where: { id: f.riderId }, select: { stripeCustomerId: true } });
  const count = await tx.ridePayment.count({ where: { rideId: f.rideId } });
  const txCount = await tx.transaction.count({ where: { rideId: f.rideId } });
  const blockers: string[] = [];
  const b = f.ride.bookings[0];
  if (!cancellationConsentMatches(f) || f.platformFeeCents !== 0) blockers.push("Cancellation identity or policy consent is inconsistent.");
  if (txCount || f.driverNetCents != null || f.status === "CONFIRMED") blockers.push("Existing driver accounting requires separate review.");
  if (f.refundedAmountCents || ["REFUNDED", "PARTIALLY_REFUNDED"].includes(f.status)) blockers.push("Refunded payment requires separate review.");
  if (f.status === "WAIVED") blockers.push("Fee already waived.");
  if (f.status === "REVIEW_REQUIRED" && f.reviewReason && !recoverableReasons.has(f.reviewReason)) blockers.push("Existing exception requires manual investigation.");
  if (card ? (!p || count !== 1 || !f.stripePaymentIntentId || f.sourceRidePaymentId !== p.id ||
      (b?.stripePaymentIntentId && b.stripePaymentIntentId !== f.stripePaymentIntentId) ||
      p.refunds.length > 0 || p.disputes.length > 0 || p.tipStatus !== TipStatus.NOT_OFFERED ||
      !!p.tipSelectedAt || !!p.tipChargedAt || (p.tipAmountCents ?? 0) !== 0)
    : (!cashRideMatches(f) || count !== 0 || !!b?.stripePaymentIntentId)) blockers.push("Original ride payment references require investigation.");
  const entries: { pi: Stripe.PaymentIntent; attempt: RecoveryAttempt | null; matches: boolean }[] = [];
  if (attempts.length > 10) throw new Error("Too many recovery attempts for one locked verification; investigate manually.");
  if (f.stripePaymentIntentId) {
    const pi = await retrieve(f.stripePaymentIntentId);
    const matches = adminChargeMatches(pi) && (card ? identityMatches(f, pi) : cashIntentMatches(f, pi, user?.stripeCustomerId ?? null));
    entries.push({ pi, attempt: null, matches });
  } else if (card || f.status === "PENDING" || f.status === "PROCESSING" || (!attempts.length &&
      !["CANCELLATION_SAVED_CARD_MISSING", "CANCELLATION_SAVED_CARD_MISMATCH"].includes(f.reviewReason ?? ""))) {
    blockers.push("Original payment identity is missing or uncertain.");
  }
  for (const a of attempts) {
    if (!a.stripePaymentIntentId) { blockers.push("Unlinked recovery attempt requires investigation."); continue; }
    const pi = await retrieve(a.stripePaymentIntentId);
    const matches = adminChargeMatches(pi) && recoveryIntentMatches(f, a, pi) && a.stripeCustomerId === user?.stripeCustomerId;
    entries.push({ pi, attempt: a, matches });
    if (a.stripeChargeId && a.stripeChargeId !== referenceId(pi.latest_charge)) blockers.push("Recovery charge reference mismatch.");
    if (a.status === "SUCCEEDED" && !adminSuccessfulCapture(pi)) blockers.push("Recorded successful recovery conflicts with Stripe.");
    if (a.status === "CANCELED" && !adminTerminalUnpaid(pi)) blockers.push("Recorded canceled recovery conflicts with Stripe.");
  }
  if (new Set(entries.map(e => e.pi.id)).size !== entries.length || entries.some(e => !e.matches)) blockers.push("Stripe payment identity mismatch.");
  const paid = entries.filter(e => adminSuccessfulCapture(e.pi));
  const effective = paid.length === 1 ? paid[0] : null;
  const otherTerminal = entries.every(e => e === effective || adminTerminalUnpaid(e.pi));
  const paidCharge = effective ? referenceId(effective.pi.latest_charge) : null;
  const feeCaptureConsistent = (!f.capturedAmountCents || f.capturedAmountCents === 300) &&
    (!f.stripeChargeId || f.stripeChargeId === paidCharge);
  const noRecordedCapture = !f.capturedAmountCents && !f.capturedAt && !f.stripeChargeId &&
    f.processorFeeCents == null && !f.stripeBalanceTransactionId;
  const sourceUnpaid = !p || (!p.capturedAt && !p.stripeChargeId && ["AUTHORIZED", "PENDING", "CANCELED"].includes(p.status));
  const original = entries.find(e => !e.attempt);
  if (p?.status === "CANCELED" && original && !adminTerminalUnpaid(original.pi)) blockers.push("Recorded authorization cancellation conflicts with Stripe.");
  if (paid.length > 1 || (effective && !otherTerminal)) blockers.push("Multiple or nonterminal payment attempts require investigation.");
  const originalPaidSafe = !card || (!!p && (effective?.attempt
    ? p.status === "CANCELED" && sourceUnpaid && !!original && adminTerminalUnpaid(original.pi)
    : ["AUTHORIZED", "CANCELLATION_FEE_CAPTURED"].includes(p.status) && (!p.stripeChargeId || p.stripeChargeId === paidCharge)));
  const canReconcile = blockers.length === 0 && !!effective && otherTerminal && feeCaptureConsistent && originalPaidSafe &&
    (effective.attempt ? effective.attempt.status !== "CANCELED" : attempts.length === 0);
  const canWaive = blockers.length === 0 && paid.length === 0 && noRecordedCapture && sourceUnpaid &&
    ["PENDING", "PROCESSING", "REVIEW_REQUIRED", "FAILED"].includes(f.status) &&
    entries.every(e => adminRetirable(e.pi, card && !e.attempt)) &&
    attempts.every(a => !a.stripeChargeId && a.status !== "SUCCEEDED");
  const report = { feeId: f.id, rideId: f.rideId, status: f.status, updatedAt: f.updatedAt.toISOString(),
    feeAmountCents: f.feeAmountCents, capturedAmountCents: f.capturedAmountCents,
    reviewReason: f.reviewReason, blockers, canReconcile, canWaive,
    releaseRequired: canWaive && entries.some(e => !adminTerminalUnpaid(e.pi)),
    attempts: attempts.map(a => ({ id: a.id, status: a.status, updatedAt: a.updatedAt.toISOString(), paymentIntentId: a.stripePaymentIntentId })),
    payments: entries.map(e => adminIntentFacts(e.pi, e.attempt?.id ?? null, e.matches)) };
  const fingerprint = createHash("sha256").update(JSON.stringify(report)).digest("hex");
  return { report: { ...report, fingerprint }, entries, effective };
}

export async function resolveAdminCancellationFee(input: { rideId: string; adminId: string; action: AdminCancellationAction;
  confirmed?: boolean; fingerprint?: string; reason?: string }) {
  adminSandboxOnly();
  const { rideId, adminId, action } = input;
  const initial = await prisma.rideCancellationFee.findUnique({ where: { rideId }, select: { id: true, rideId: true, riderId: true } });
  if (!initial) throw new Error("No cancellation fee exists for this ride.");
  if (action === "VERIFY") return withReservationLock(initial, async (tx, id) => {
    await assertCancellationAdmin(tx, adminId);
    return (await inspectAdminCancellation(tx, await readFee(tx, id))).report;
  });
  if (action !== "RECONCILE" && action !== "WAIVE") throw new Error("Invalid action.");
  const reason = input.reason?.trim() ?? "";
  if (!input.confirmed || reason.length < 5 || reason.length > 500 || !input.fingerprint) throw new Error("Explicit confirmation, reason and current verification required.");
  function requireCurrent(v: Awaited<ReturnType<typeof inspectAdminCancellation>>) {
    if (v.report.fingerprint !== input.fingerprint || !(action === "RECONCILE" ? v.report.canReconcile : v.report.canWaive))
      throw new Error("Payment state changed or is not safe for this action. Verify again.");
  }
  // Commit audit intent BEFORE any external release. A lost response or database failure leaves a trace.
  const audit = await withReservationLock(initial, async (tx, id) => {
    await assertCancellationAdmin(tx, adminId);
    const f = await readFee(tx, id), v = await inspectAdminCancellation(tx, f);
    requireCurrent(v);
    return tx.rideCancellationAdminAction.create({ data: { feeId: id, adminId, action, reason,
      beforeStatus: f.status, evidence: v.report } });
  });
  try {
    return await withReservationLock(initial, async (tx, id) => {
      await assertCancellationAdmin(tx, adminId);
      const f = await readFee(tx, id), v = await inspectAdminCancellation(tx, f);
      requireCurrent(v);
      if (action === "RECONCILE") {
        const e = v.effective!;
        if (e.attempt) await reconcileRecovery(tx, f, e.attempt, e.pi);
        else await reconcile(tx, f, e.pi);
        const updated = await readFee(tx, id);
        if (updated.status !== "CAPTURED_FEE_PENDING" || updated.capturedAmountCents !== 300 || !updated.stripeChargeId || updated.refundedAmountCents)
          throw new Error("Payment reconciliation did not establish a valid capture.");
      } else {
        // Retire all known unpaid intents under the same lock as rider recovery. No charge/refund/transfer.
        for (const e of v.entries) {
          const card = f.originalPaymentType === PaymentType.CARD && !e.attempt;
          if (!await retireUnpaidIntent(e.pi, `admin_waive:${audit.id}:${e.pi.id}`, card))
            throw new Error("Unable to confirm unpaid authorization release. Fee remains unresolved.");
        }
        // Re-read live Stripe for every intent after retirement; never waive on an uncertain outcome.
        for (const e of v.entries) {
          const pi = await retrieve(e.pi.id);
          const customer = await tx.user.findUnique({ where: { id: f.riderId }, select: { stripeCustomerId: true } });
          const matches = e.attempt ? recoveryIntentMatches(f, e.attempt, pi) : f.originalPaymentType === PaymentType.CARD
            ? identityMatches(f, pi) : cashIntentMatches(f, pi, customer?.stripeCustomerId ?? null);
          if (!matches || !adminTerminalUnpaid(pi) || !adminChargeMatches(pi)) throw new Error("Unpaid payment retirement could not be verified.");
          if (e.attempt) await tx.rideCancellationRecoveryAttempt.update({ where: { id: e.attempt.id }, data: { status: "CANCELED" } });
        }
        if (f.sourceRidePayment) await tx.ridePayment.update({ where: { id: f.sourceRidePayment.id }, data: {
          status: RidePaymentStatus.CANCELED, canceledAt: f.sourceRidePayment.canceledAt ?? new Date(),
        } });
        await tx.rideCancellationFee.update({ where: { id }, data: { status: "WAIVED", reviewReason: null, reconciledAt: new Date() } });
      }
      const updated = await readFee(tx, id);
      await tx.rideCancellationAdminAction.update({ where: { id: audit.id }, data: { outcome: "COMPLETED", afterStatus: updated.status,
        completedAt: new Date(), result: { capturedAmountCents: updated.capturedAmountCents, stripeChargeId: updated.stripeChargeId,
          processorFeeCents: updated.processorFeeCents, waived: updated.status === "WAIVED" } } });
      return { feeId: id, status: updated.status, auditId: audit.id };
    });
  } catch (error) {
    // Some unpaid intents may have been released; never claim rollback of Stripe. Durable REQUESTED remains if DB unavailable.
    try { await prisma.rideCancellationAdminAction.updateMany({ where: { id: audit.id, outcome: "REQUESTED" }, data: {
      outcome: "REVIEW_REQUIRED", completedAt: new Date(), result: { message: "Action not confirmed; verify actual Stripe state again." },
    } }); } catch { /* original audit request remains durable */ }
    throw error;
  }
}

// Read-only payout verification, using the same evidence rules as Admin reconciliation.
// Caller holds driver/fee row locks and has already validated its immutable allocation.
export async function verifyCancellationPayoutAllocation(tx: Prisma.TransactionClient, allocation: {
  feeId: string; netAmountCents: number; processorFeeCents: number;
  stripeChargeId: string; stripeBalanceTransactionId: string;
}) {
  adminSandboxOnly();
  const f = await readFee(tx, allocation.feeId);
  if (f.status !== "CAPTURED_FEE_PENDING" || f.capturedAmountCents !== 300 || f.refundedAmountCents ||
      f.processorFeeCents !== allocation.processorFeeCents || allocation.netAmountCents !== 300 - allocation.processorFeeCents ||
      f.stripeChargeId !== allocation.stripeChargeId || f.stripeBalanceTransactionId !== allocation.stripeBalanceTransactionId || f.reviewReason)
    throw new Error("Cancellation allocation evidence changed.");
  const v = await inspectAdminCancellation(tx, f);
  const pi = v.effective?.pi, charge = pi?.latest_charge;
  const balance = charge && typeof charge !== "string" ? charge.balance_transaction : null;
  if (!v.report.canReconcile || !charge || typeof charge === "string" || charge.id !== allocation.stripeChargeId ||
      !balance || typeof balance === "string" || balance.id !== allocation.stripeBalanceTransactionId ||
      balance.currency !== "usd" || balance.amount !== 300 || balance.fee !== allocation.processorFeeCents ||
      balance.net !== allocation.netAmountCents || referenceId(balance.source) !== charge.id || balance.status !== "available")
    throw new Error("Cancellation capture, actual fee or available Stripe balance could not be verified.");
}
