// lib/payments/captureFinalCardPayment.ts

import {
  PaymentType,
  RidePaymentStatus,
  RideStatus,
  TipStatus,
  TransactionStatus,
} from "@prisma/client";
import type { Prisma } from "@prisma/client";
import type Stripe from "stripe";

import { replaceFinalAuthorization } from "./finalAuthorization";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";

import { recordRideCardFee } from "@/lib/payments/recordRideCardFee";
import { legacyUsageFee } from "@/lib/payments/rideUsageSnapshot";

export type CaptureFinalSuccess = {
  ok: true;
  capturedAmountCents: number;
  finalFareCents: number;
  tipAmountCents: number;
  totalAmountCents: number;
  stripeStatus: string;
};

export type CaptureFinalFailure = {
  ok: false;
  status: number;
  error: string;
  needsFallbackCharge?: boolean;
  authorizedAmountCents?: number;
  finalFareCents?: number;
  tipAmountCents?: number;
  totalAmountCents?: number;
  shortfallCents?: number;
};

export type CaptureFinalResult =
  | CaptureFinalSuccess
  | CaptureFinalFailure;

function safeNonNegativeInt(value: unknown): number {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0
    ? Math.round(value)
    : 0;
}

function computeDriverSplit(args: {
  recordedFee: number | null;
  baseFareCents: number;
  tipAmountCents: number;
}) {
  const baseFareCents = Math.max(0, Math.round(args.baseFareCents));
  const tipAmountCents = Math.max(0, Math.round(args.tipAmountCents));

  const serviceFeeCents = args.recordedFee ?? legacyUsageFee(baseFareCents);

  const grossAmountCents = baseFareCents + tipAmountCents;
  const netAmountCents = Math.max(
    0,
    baseFareCents - serviceFeeCents + tipAmountCents
  );

  return {
    grossAmountCents,
    serviceFeeCents,
    netAmountCents,
  };
}

async function upsertTransactionForRide(
  tx: Prisma.TransactionClient,
  args: {
    rideId: string;
    driverId: string;
    recordedFee: number | null;
    baseFareCents: number;
    tipAmountCents: number;
  }
) {
  const split = computeDriverSplit({
    recordedFee: args.recordedFee,
    baseFareCents: args.baseFareCents,
    tipAmountCents: args.tipAmountCents,
  });

  const existing = await tx.transaction.findFirst({
    where: {
      rideId: args.rideId,
      driverId: args.driverId,
    },
    select: { id: true },
  });

  if (existing) {
    return tx.transaction.update({
      where: { id: existing.id },
      data: {
        grossAmountCents: split.grossAmountCents,
        serviceFeeCents: split.serviceFeeCents,
        netAmountCents: split.netAmountCents,
        status: TransactionStatus.COMPLETED,
      },
    });
  }

  return tx.transaction.create({
    data: {
      rideId: args.rideId,
      driverId: args.driverId,
      grossAmountCents: split.grossAmountCents,
      serviceFeeCents: split.serviceFeeCents,
      netAmountCents: split.netAmountCents,
      status: TransactionStatus.COMPLETED,
    },
  });
}

/**
 * Reconcile an existing, successful manual-capture card PaymentIntent.
 * This function never makes a Stripe charge or capture request.
 *
 * null means the intent is outside this normal card-ride flow.
 * A failure result requires manual review; database errors are thrown so
 * webhook delivery can be retried.
 */
export async function reconcileSucceededCardPayment(
  pi: Stripe.PaymentIntent,
  expected?: {
    paymentId: string;
    finalFareCents: number;
    tipAmountCents: number;
  }
): Promise<CaptureFinalResult | null> {
  const conflict = (error: string): CaptureFinalFailure => ({
    ok: false,
    status: 409,
    error,
  });

  if (pi.status !== "succeeded" || pi.capture_method !== "manual") {
    return expected
      ? conflict("Stripe payment is not a successful manual card capture.")
      : null;
  }

  const charge = pi.latest_charge;
  const chargeId = typeof charge === "string" ? charge : charge?.id;

  return prisma.$transaction(async (tx) => {
    const payment = await tx.ridePayment.findUnique({
      where: { stripePaymentIntentId: pi.id },
      select: {
        id: true,
        rideId: true,
        riderId: true,
        provider: true,
        paymentType: true,
        currency: true,
        amountCents: true,
        status: true,
        capturedAt: true,
        stripeChargeId: true,
        finalAmountCents: true,
        tipAmountCents: true,
        tipStatus: true,
        refunds: { take: 1, select: { id: true } },
        ride: { select: { driverId: true, status: true, usagePolicy: true, usageFareCents: true, usageFeeCents: true } },
      },
    });

    if (!payment || payment.provider !== "STRIPE" ||
        payment.paymentType !== PaymentType.CARD) {
      return expected
        ? conflict("Matching Stripe card ride payment not found.")
        : null;
    }

    if (expected && payment.id !== expected.paymentId) {
      return conflict("Stripe payment identity does not match.");
    }

    // This path is deliberately separate from unpaid-cash fallback,
    // membership charges and refund/dispute processing.
    if (payment.tipStatus !== TipStatus.PENDING &&
        payment.tipStatus !== TipStatus.SKIPPED &&
        payment.tipStatus !== TipStatus.SUCCEEDED) {
      return conflict("Tip decision is not resolved. Manual review is required.");
    }

    if (payment.status === RidePaymentStatus.REFUNDED) {
      return expected ? conflict("Payment has been refunded.") : null;
    }

    if (payment.refunds.length > 0 ||
        (charge && typeof charge !== "string" &&
          (charge.refunded || charge.amount_refunded > 0 || charge.disputed))) {
      return conflict("Refund or dispute history requires manual reconciliation.");
    }

    if (payment.ride?.status !== RideStatus.COMPLETED ||
        !payment.ride.driverId || !chargeId ||
        payment.currency.toLowerCase() !== pi.currency.toLowerCase()) {
      return conflict("Ride, driver, charge or currency could not be verified.");
    }

    const driverId = payment.ride.driverId;
    const rawTip = payment.tipAmountCents;
    const tipped = payment.tipStatus === TipStatus.PENDING ||
      payment.tipStatus === TipStatus.SUCCEEDED;

    if (tipped && (typeof rawTip !== "number" ||
        !Number.isSafeInteger(rawTip) || rawTip <= 0)) {
      return conflict("Stored tip amount is invalid.");
    }

    if (!tipped && rawTip != null && rawTip !== 0) {
      return conflict("Skipped tip has a nonzero stored amount.");
    }

    const tipAmountCents = tipped ? safeNonNegativeInt(rawTip) : 0;
    const storedAmount = payment.finalAmountCents;

    if (typeof storedAmount !== "number" ||
        !Number.isSafeInteger(storedAmount) || storedAmount <= 0) {
      return conflict("Stored ride amount is invalid.");
    }

    const alreadyConfirmed =
      payment.status === RidePaymentStatus.SUCCEEDED &&
      payment.capturedAt !== null;

    // Before capture, finalAmountCents stores the fare only.
    // After capture, it stores fare + tip.
    const finalFareCents = alreadyConfirmed
      ? storedAmount - tipAmountCents
      : storedAmount;
    const totalAmountCents = finalFareCents + tipAmountCents;

    if (finalFareCents <= 0 ||
        !Number.isSafeInteger(totalAmountCents) ||
        totalAmountCents > payment.amountCents ||
        pi.amount_received !== totalAmountCents ||
        (expected &&
          (expected.finalFareCents !== finalFareCents ||
            expected.tipAmountCents !== tipAmountCents))) {
      return conflict("Stripe amount does not match the stored final fare and tip.");
    }

    if (payment.ride.usagePolicy?.startsWith("bands:") &&
        (payment.ride.usageFareCents !== finalFareCents || payment.ride.usageFeeCents == null)) {
      return conflict("The captured fare differs from the saved pricing snapshot. Review required.");
    }

    const success: CaptureFinalSuccess = {
      ok: true,
      capturedAmountCents: totalAmountCents,
      finalFareCents,
      tipAmountCents,
      totalAmountCents,
      stripeStatus: pi.status,
    };

    const finalTipStatus = tipped ? TipStatus.SUCCEEDED : TipStatus.SKIPPED;

    if (alreadyConfirmed) {
      // Duplicate or delayed webhook: never rewrite historical accounting.
      if (payment.stripeChargeId !== chargeId ||
          payment.tipStatus !== finalTipStatus) {
        return conflict("Existing payment confirmation does not match Stripe.");
      }
      return success;
    }

    if (payment.capturedAt !== null ||
        (payment.status !== RidePaymentStatus.AUTHORIZED &&
          payment.status !== RidePaymentStatus.PENDING) ||
        (payment.tipStatus !== TipStatus.PENDING &&
          payment.tipStatus !== TipStatus.SKIPPED) ||
        (payment.stripeChargeId !== null &&
          payment.stripeChargeId !== chargeId)) {
      return conflict("Payment state requires manual reconciliation.");
    }

    // Do not automatically reconcile a second captured payment for this ride.
    const otherCaptured = await tx.ridePayment.findFirst({
      where: {
        rideId: payment.rideId,
        riderId: payment.riderId,
        id: { not: payment.id },
        capturedAt: { not: null },
      },
      select: { id: true },
    });
    if (otherCaptured) {
      return conflict("Another captured payment exists for this ride.");
    }

    const capturedAt = new Date();
    const updated = await tx.ridePayment.updateMany({
      where: {
        id: payment.id,
        rideId: payment.rideId,
        riderId: payment.riderId,
        provider: payment.provider,
        paymentType: PaymentType.CARD,
        stripePaymentIntentId: pi.id,
        stripeChargeId: payment.stripeChargeId,
        capturedAt: null,
        status: payment.status,
        currency: payment.currency,
        amountCents: payment.amountCents,
        tipStatus: payment.tipStatus,
        finalAmountCents: storedAmount,
        tipAmountCents: rawTip,
        ride: { status: RideStatus.COMPLETED, driverId },
        refunds: { none: {} },
      },
      data: {
        status: RidePaymentStatus.SUCCEEDED,
        capturedAt,
        ...(payment.ride.usagePolicy ? {
          cardFeeState: payment.ride.usageFareCents === finalFareCents ? "PENDING" : "REVIEW",
        } : {}),
        finalAmountCents: totalAmountCents,
        tipStatus: finalTipStatus,
        tipChargedAt: tipped ? capturedAt : null,
        stripeChargeId: chargeId,
      },
    });

    if (updated.count !== 1) {
      // Another request may have completed the same payment first.
      const current = await tx.ridePayment.findUnique({
        where: { id: payment.id },
        select: {
          status: true,
          capturedAt: true,
          stripePaymentIntentId: true,
          stripeChargeId: true,
          finalAmountCents: true,
          tipStatus: true,
          tipAmountCents: true,
        },
      });

      if (current?.status === RidePaymentStatus.SUCCEEDED &&
          current.capturedAt &&
          current.stripePaymentIntentId === pi.id &&
          current.stripeChargeId === chargeId &&
          current.finalAmountCents === totalAmountCents &&
          current.tipStatus === finalTipStatus &&
          safeNonNegativeInt(current.tipAmountCents) === tipAmountCents) {
        return success;
      }

      // A concurrent state change might be temporary. Let Stripe retry.
      throw new Error("Payment state changed during Stripe reconciliation.");
    }

    if (pi.metadata?.replaces && pi.metadata.paymentId === payment.id) {
      await tx.booking.updateMany({where:{rideId:payment.rideId,riderId:payment.riderId,
        stripePaymentIntentId:pi.id},data:{stripePaymentIntentStatus:"succeeded"}});
    }
    if (pi.metadata?.kind === "fare_recovery") {
      const resolved = await tx.fareRecovery.updateMany({
        where:{rideId:payment.rideId, riderId:payment.riderId, paymentId:payment.id,
          state:"PAYING", fareCents:finalFareCents, sourceId:pi.metadata.sourceId},
        data:{state:"PAID"},
      });
      if (!resolved.count || tipAmountCents || pi.livemode) throw Error("Recovery conflict");
    }
    await upsertTransactionForRide(tx, {
      rideId: payment.rideId,
      driverId,
      recordedFee: payment.ride.usageFareCents === finalFareCents ? payment.ride.usageFeeCents : null,
      baseFareCents: finalFareCents,
      tipAmountCents,
    });

    return success;
  });
}

export async function captureFinalCardPayment(args: {
  riderId: string;
  rideId: string;
  paymentId: string;
  expectedIntentId?: string;
}): Promise<CaptureFinalResult> {
  const riderId = args.riderId.trim();
  const rideId = args.rideId.trim();
  const paymentId = args.paymentId.trim();

  if (!riderId) {
    return {
      ok: false,
      status: 401,
      error: "Not authenticated",
    };
  }

  if (!rideId) {
    return {
      ok: false,
      status: 400,
      error: "Invalid rideId",
    };
  }

  if (!paymentId) {
    return {
      ok: false,
      status: 400,
      error: "Invalid paymentId",
    };
  }

  try {
    const payment = await prisma.ridePayment.findFirst({
      where: {
        id: paymentId,
        rideId,
        riderId,
        paymentType: PaymentType.CARD,
        provider: "STRIPE",
        stripePaymentIntentId: args.expectedIntentId ?? { not: null },
        capturedAt: null,
        status: {
          in: [
            RidePaymentStatus.AUTHORIZED,
            RidePaymentStatus.PENDING,
          ],
        },
      },
      select: {
        id: true,
        rideId: true,
        riderId: true,
        amountCents: true,
        stripePaymentIntentId: true,
        finalAmountCents: true,
        tipAmountCents: true,
        tipStatus: true,
        ride: {
          select: {
            driverId: true,
            status: true,
          },
        },
      },
    });

    if (!payment?.stripePaymentIntentId) {
      return {
        ok: false,
        status: 404,
        error: "Authorized payment not found",
      };
    }

    if (payment.ride?.status !== RideStatus.COMPLETED) {
      return {
        ok: false,
        status: 409,
        error: "Ride must be completed before final payment capture.",
      };
    }

    if (
      payment.tipStatus !== TipStatus.PENDING &&
      payment.tipStatus !== TipStatus.SKIPPED
    ) {
      return {
        ok: false,
        status: 409,
        error: "Tip selection must be resolved before final payment capture.",
      };
    }

    if (!payment.ride.driverId) {
      return {
        ok: false,
        status: 409,
        error: "Ride has no assigned driver. Manual review is required.",
      };
    }

    const fare = payment.finalAmountCents;
    if (typeof fare !== "number" ||
        !Number.isSafeInteger(fare) || fare <= 0 ||
        (payment.tipStatus === TipStatus.PENDING &&
          (typeof payment.tipAmountCents !== "number" ||
            !Number.isSafeInteger(payment.tipAmountCents) ||
            payment.tipAmountCents <= 0)) ||
        (payment.tipStatus === TipStatus.SKIPPED &&
          payment.tipAmountCents != null && payment.tipAmountCents !== 0)) {
      return {
        ok: false,
        status: 409,
        error: "Stored final fare or tip is invalid. Manual review is required.",
      };
    }

    const finalFareCents = fare;
    const tipAmountCents =
      payment.tipStatus === TipStatus.PENDING
        ? safeNonNegativeInt(payment.tipAmountCents)
        : 0;

    const totalAmountCents = finalFareCents + tipAmountCents;

    if (totalAmountCents <= 0) {
      return {
        ok: false,
        status: 400,
        error: "Nothing to capture",
      };
    }

    const otherCaptured = await prisma.ridePayment.findFirst({
      where: {
        rideId,
        riderId,
        id: { not: payment.id },
        capturedAt: { not: null },
      },
      select: { id: true },
    });

    if (otherCaptured) {
      return {
        ok: false,
        status: 409,
        error: "Another captured payment exists for this ride. Manual review is required.",
      };
    }

    if (totalAmountCents > payment.amountCents) {
      try {
        const next = await replaceFinalAuthorization({
          id:payment.id, original:payment.stripePaymentIntentId, rideId, riderId,
          fare:finalFareCents, tip:tipAmountCents, held:payment.amountCents,
        });
        // Re-read the linked payment and use the usual idempotent capture and ledger.
        return await captureFinalCardPayment({paymentId:payment.id,rideId,riderId,expectedIntentId:next});
      } catch {
        console.warn("FINAL_AUTHORIZATION_REVIEW", payment.id);
        return {ok:false,status:409,
          error:"Payment is unconfirmed. Your fare and tip selection are saved for review.",
          authorizedAmountCents:payment.amountCents, finalFareCents,tipAmountCents,totalAmountCents,
          shortfallCents:totalAmountCents-payment.amountCents};
      }
    }

    // Stripe is external to the database transaction. Never hold a database
    // transaction open while waiting for the Stripe capture request.
    let pi: Awaited<ReturnType<typeof stripe.paymentIntents.capture>>;

    try {
      pi = await stripe.paymentIntents.capture(
        payment.stripePaymentIntentId,
        {
          amount_to_capture: totalAmountCents,
        },
        {
          idempotencyKey: `ride_final_capture_${payment.id}`,
        }
      );
    } catch (error) {
      console.error("[captureFinalCardPayment] Capture error:", error);

      const currentIntent = await stripe.paymentIntents
        .retrieve(payment.stripePaymentIntentId, {
          expand: ["latest_charge"],
        })
        .catch(() => null);

      if (currentIntent?.status === "canceled") {
        return {
          ok: false,
          status: 409,
          error: "Card authorization is no longer available for capture.",
          needsFallbackCharge: true,
          authorizedAmountCents: payment.amountCents,
          finalFareCents,
          tipAmountCents,
          totalAmountCents,
        };
      }

      if (currentIntent?.status === "succeeded") {
        // Capture already succeeded. Reconcile the existing payment below.
        pi = currentIntent;
      } else {
        return {
          ok: false,
          status: 409,
          error:
            "Payment capture could not be confirmed. Reconciliation is required before another charge.",
        };
      }
    }

    if (pi.status !== "succeeded") {
      return {
        ok: false,
        status: 400,
        error: `Capture did not succeed (status: ${pi.status})`,
      };
    }

    if (
      pi.id !== payment.stripePaymentIntentId ||
      pi.amount_received !== totalAmountCents
    ) {
      console.error("[captureFinalCardPayment] Stripe amount mismatch:", {
        paymentId: payment.id,
        stripePaymentIntentId: pi.id,
        expectedAmountCents: totalAmountCents,
        receivedAmountCents: pi.amount_received,
      });

      return {
        ok: false,
        status: 409,
        error:
          "Stripe payment amount could not be reconciled. Manual review is required.",
      };
    }

    try {
      const result = await reconcileSucceededCardPayment(pi, {
        paymentId: payment.id,
        finalFareCents,
        tipAmountCents,
      });

      if (!result || !result.ok) {
        console.error("[captureFinalCardPayment] Reconciliation requires review:", {
          paymentId: payment.id,
          stripePaymentIntentId: pi.id,
          result,
        });
        return result ?? {
          ok: false,
          status: 409,
          error: "Payment could not be reconciled. Manual review is required.",
        };
      }

      // Fee lookup is independent of a successful capture. Webhooks can finish it later.
      try {
        await recordRideCardFee(pi.id);
      } catch {
        console.warn("[captureFinalCardPayment] Fee lookup pending", payment.id);
      }
      return result;
    } catch (error) {
      console.error(
        "[captureFinalCardPayment] Stripe capture succeeded, but local accounting requires reconciliation:",
        {
          paymentId: payment.id,
          rideId: payment.rideId,
          stripePaymentIntentId: pi.id,
          capturedAmountCents: pi.amount_received,
          error,
        }
      );

      return {
        ok: false,
        status: 409,
        error:
          "Stripe capture succeeded, but local payment confirmation failed. Reconciliation is required before another charge.",
      };
    }
  } catch (err) {
    console.error("Final capture error:", err);

    return {
      ok: false,
      status: 500,
      error: "Failed to capture final amount",
    };
  }
}
