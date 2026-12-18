// lib/payments/cancelRideAuthorization.ts
// Server-only service. Call only after an explicitly requested ride cancellation
// has committed. No scheduler, capture, refund, transfer, or new authorization.
import { BookingStatus, PaymentType, RidePaymentStatus, RideStatus } from "@prisma/client";
import type Stripe from "stripe";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";

type CancellationInput = {
  rideId: string;
  riderId: string;
  // The caller must derive this identity from an authenticated session.
  // For this initial rider-only workflow it must equal riderId.
  actorUserId: string;
};

export type CancelRideAuthorizationResult =
  | { state: "NO_AUTHORIZATION_RECORDED" }
  | { state: "CANCELED" | "ALREADY_CANCELED"; ridePaymentId: string; canceledAt: string }
  | { state: "REVIEW_REQUIRED"; reason: string };

const review = (reason: string): CancelRideAuthorizationResult => ({ state: "REVIEW_REQUIRED", reason });
const stripeOptions = { timeout: 5000, maxNetworkRetries: 0 };

export async function cancelRideAuthorization(input: CancellationInput): Promise<CancelRideAuthorizationResult> {
  const { rideId, riderId, actorUserId } = input;
  if (!rideId || !riderId || actorUserId !== riderId) return review("INVALID_RIDER_IDENTITY");
  // Initial rollout is sandbox-only. Do not relax this until live deployment is approved.
  if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) return review("SANDBOX_KEY_REQUIRED");

  try {
    return await prisma.$transaction(async (tx): Promise<CancelRideAuthorizationResult> => {
      // Coordinate with the ride lifecycle lock. This does NOT yet serialize
      // authorization paths that call Stripe outside their Ride transaction.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Ride" WHERE "id" = ${rideId} FOR UPDATE
      `;
      if (!locked.length) return review("RIDE_NOT_FOUND");
      // A committed fee reservation owns this authorization. Never release it here.
      if (await tx.rideCancellationFee.findUnique({ where: { rideId }, select: { id: true } })) {
        return review("CANCELLATION_FEE_OWNS_AUTHORIZATION");
      }
      const ride = await tx.ride.findUnique({
        where: { id: rideId },
        select: { status: true, riderId: true, driverId: true, tripStartedAt: true, tripCompletedAt: true },
      });
      if (!ride || ride.status !== RideStatus.CANCELLED || ride.tripStartedAt || ride.tripCompletedAt) {
        return review("RIDE_NOT_CANCELED_BEFORE_METER_START");
      }
      if (ride.riderId && ride.riderId !== riderId) return review("RIDER_MISMATCH");

      const bookings = await tx.booking.findMany({
        where: { rideId },
        select: { id: true, riderId: true, status: true, paymentType: true, stripePaymentIntentId: true },
      });
      if (bookings.some(b => b.riderId !== riderId || b.status !== BookingStatus.CANCELLED)) {
        return review("BOOKING_IDENTITY_OR_STATUS_MISMATCH");
      }
      if (!ride.riderId && !bookings.length) return review("RIDER_OWNERSHIP_UNCONFIRMED");

      // Check all payment attempts, not only the most recent one.
      const payments = await tx.ridePayment.findMany({
        where: { rideId },
        select: {
          id: true, riderId: true, provider: true, paymentType: true, status: true,
          currency: true, amountCents: true, stripePaymentIntentId: true,
          stripeCustomerId: true, stripeChargeId: true, capturedAt: true, canceledAt: true,
          tipSelectedAt: true, tipChargedAt: true, tipAmountCents: true,
          refunds: { select: { id: true }, take: 1 },
          disputes: { select: { id: true }, take: 1 },
        },
      });
      if (payments.some(p => p.riderId !== riderId)) return review("PAYMENT_RIDER_MISMATCH");
      if (payments.length === 0) {
        // A missing local row is NOT proof that Stripe has no authorization.
        if (bookings.some(b => b.stripePaymentIntentId) ||
            (ride.driverId && (!bookings.length || bookings.some(b => b.paymentType !== PaymentType.CASH)))) {
          return review("POSSIBLE_UNRECORDED_AUTHORIZATION");
        }
        return { state: "NO_AUTHORIZATION_RECORDED" };
      }
      if (payments.length !== 1 || bookings.length !== 1) return review("MULTIPLE_OR_MISSING_PAYMENT_REFERENCES");
      const payment = payments[0];
      const booking = bookings[0];
      if (payment.provider !== "STRIPE" || payment.paymentType !== PaymentType.CARD ||
          booking.paymentType !== PaymentType.CARD || !payment.stripePaymentIntentId) {
        return review("UNSUPPORTED_PAYMENT_RECORD");
      }
      if (booking.stripePaymentIntentId && booking.stripePaymentIntentId !== payment.stripePaymentIntentId) {
        return review("BOOKING_PAYMENT_INTENT_MISMATCH");
      }
      if (payment.capturedAt || payment.stripeChargeId || payment.refunds.length || payment.disputes.length ||
          payment.tipSelectedAt || payment.tipChargedAt || (payment.tipAmountCents ?? 0) !== 0) {
        return review("CAPTURE_REFUND_DISPUTE_OR_TIP_EVIDENCE");
      }
      const openStatus = payment.status === RidePaymentStatus.AUTHORIZED || payment.status === RidePaymentStatus.PENDING;
      if (!openStatus && payment.status !== RidePaymentStatus.CANCELED) return review("LOCAL_PAYMENT_STATUS_UNSAFE");
      if (openStatus && payment.canceledAt) return review("LOCAL_CANCELLATION_STATUS_MISMATCH");
      if (!Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0 || payment.currency.toLowerCase() !== "usd") {
        return review("INVALID_LOCAL_AMOUNT_OR_CURRENCY");
      }
      const piId = payment.stripePaymentIntentId;
      const matches = (pi: Stripe.PaymentIntent) => {
        const customerId = typeof pi.customer === "string" ? pi.customer : pi.customer?.id;
        return pi.id === piId && !pi.livemode && pi.capture_method === "manual" &&
          pi.currency.toLowerCase() === payment.currency.toLowerCase() && pi.amount === payment.amountCents &&
          pi.amount_received === 0 && pi.metadata.kind === "ride_authorization" &&
          pi.metadata.rideId === rideId && pi.metadata.bookingId === booking.id && pi.metadata.riderId === riderId &&
          (!pi.metadata.driverId || pi.metadata.driverId === ride.driverId) &&
          (!payment.stripeCustomerId || customerId === payment.stripeCustomerId);
      };
      let pi = await stripe.paymentIntents.retrieve(piId, { expand: ["latest_charge"] }, stripeOptions);
      if (!matches(pi)) return review("STRIPE_IDENTITY_OR_AMOUNT_MISMATCH");
      const charge = pi.latest_charge;
      if (typeof charge === "string" || (charge && (charge.captured || charge.disputed || charge.amount_captured > 0))) {
        return review("STRIPE_CHARGE_REQUIRES_REVIEW");
      }
      let alreadyCanceled = pi.status === "canceled";
      if (!alreadyCanceled) {
        if (!openStatus || pi.status !== "requires_capture" || pi.amount_capturable !== payment.amountCents ||
            !charge || charge.refunded || charge.amount_refunded !== 0) {
          return review("STRIPE_AUTHORIZATION_NOT_SAFE_TO_CANCEL");
        }
        try {
          pi = await stripe.paymentIntents.cancel(piId, { cancellation_reason: "requested_by_customer" }, {
            ...stripeOptions, idempotencyKey: `ride_auth_cancel:${payment.id}`,
          });
        } catch {
          // A timeout or concurrent Stripe cancellation may have succeeded.
          // Retrieve before classifying it; never issue an unrelated refund.
          pi = await stripe.paymentIntents.retrieve(piId, { expand: ["latest_charge"] }, stripeOptions);
          alreadyCanceled = pi.status === "canceled";
        }
      }
      if (!matches(pi) || pi.status !== "canceled" || pi.amount_capturable !== 0 ||
          typeof pi.canceled_at !== "number" || !Number.isSafeInteger(pi.canceled_at) || pi.canceled_at <= 0) {
        return review("STRIPE_CANCELLATION_NOT_CONFIRMED");
      }
      const canceledAt = new Date(pi.canceled_at * 1000);
      if (payment.status === RidePaymentStatus.CANCELED && payment.canceledAt?.getTime() === canceledAt.getTime()) {
        return { state: "ALREADY_CANCELED", ridePaymentId: payment.id, canceledAt: canceledAt.toISOString() };
      }
      const updated = await tx.ridePayment.updateMany({
        where: { id: payment.id, rideId, riderId, stripePaymentIntentId: piId,
          status: payment.status, capturedAt: null, stripeChargeId: null, canceledAt: payment.canceledAt,
          refunds: { none: {} }, disputes: { none: {} },
        },
        data: { status: RidePaymentStatus.CANCELED, canceledAt },
      });
      if (updated.count !== 1) return review("LOCAL_PAYMENT_CHANGED_AFTER_STRIPE_CHECK");
      await tx.rideAuditLog.create({
        data: {
          bookingId: booking.id, actorUserId, type: "CARD_AUTHORIZATION_CANCELED",
          message: "Stripe confirmed cancellation of an uncaptured ride authorization.",
          meta: { rideId, ridePaymentId: payment.id, paymentIntentId: piId,
            authorizedAmountCents: payment.amountCents, receivedAmountCents: 0,
            canceledAt: canceledAt.toISOString(), alreadyCanceled },
        },
      });
      return { state: alreadyCanceled ? "ALREADY_CANCELED" : "CANCELED", ridePaymentId: payment.id, canceledAt: canceledAt.toISOString() };
    }, { maxWait: 5000, timeout: 25000 });
  } catch (error) {
    // Stripe and PostgreSQL are not atomic. A later explicit retry can reconcile
    // a Stripe cancellation if the database commit failed. Do not claim release.
    console.error("[cancelRideAuthorization] verification or persistence failed", { rideId, name: error instanceof Error ? error.name : "UnknownError" });
    return review("STRIPE_OR_DATABASE_OPERATION_FAILED");
  }
}
