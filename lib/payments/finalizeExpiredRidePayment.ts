
import {
  PaymentType,
  RidePaymentStatus,
  RideStatus,
  TipStatus,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";

import {
  captureFinalCardPayment,
} from "@/lib/payments/captureFinalCardPayment";

type FinalizeExpiredRidePaymentArgs = {
  paymentId: string;
  activationCutoff: Date;
  expectedIntentId?: string;
  expectedUpdatedAt?: Date;
};

export async function finalizeExpiredRidePayment(
  args: FinalizeExpiredRidePaymentArgs
) {
  const paymentId = args.paymentId.trim();
  const activationCutoff = args.activationCutoff;
  const now = new Date();

  // Fail closed if automatic finalization
  // has not been given a valid activation cutoff.
  if (
    !paymentId ||
    !Number.isFinite(activationCutoff.getTime())
  ) {
    return {
      ok: false,
      outcome: "REVIEW_REQUIRED",
      reason: "Invalid payment ID or activation cutoff.",
    } as const;
  }

  const payment = await prisma.ridePayment.findFirst({
    where: {
      id: paymentId,
      provider: "STRIPE",
      paymentType: PaymentType.CARD,
      stripePaymentIntentId: args.expectedIntentId ?? { not: null },
      updatedAt: args.expectedUpdatedAt,
      capturedAt: null,

      status: {
        in: [
          RidePaymentStatus.AUTHORIZED,
          RidePaymentStatus.PENDING,
        ],
      },

      tipStatus: {
        in: [
          TipStatus.ELIGIBLE,
          TipStatus.PENDING,
          TipStatus.SKIPPED,
        ],
      },

      tipEligibleUntil: {
        lte: now,
      },

      refunds: { none: {} },
      disputes: { none: {} },

      ride: {
        status: RideStatus.COMPLETED,
        driverId: { not: null },
        tripCompletedAt: {
          gte: activationCutoff,
          lte: now,
        },
      },
    },

    select: {
      id: true,
      rideId: true,
      riderId: true,
      status: true,
      tipStatus: true,
      finalAmountCents: true,
    },
  });

  if (!payment) {
    return {
      ok: true,
      outcome: "SKIPPED",
      reason: "Payment is not eligible for automatic finalization.",
    } as const;
  }

  const finalFareCents = payment.finalAmountCents;

  if (
    typeof finalFareCents !== "number" ||
    !Number.isSafeInteger(finalFareCents) ||
    finalFareCents <= 0
  ) {
    return {
      ok: false,
      outcome: "REVIEW_REQUIRED",
      reason: "Final ride fare is invalid.",
    } as const;
  }

  // Do not automatically process a ride with
  // another captured or unresolved payment.
  const conflictingPayment =
    await prisma.ridePayment.findFirst({
      where: {
        rideId: payment.rideId,
        riderId: payment.riderId,
        id: { not: payment.id },

        OR: [
          { capturedAt: { not: null } },
          {
            status: {
              in: [
                RidePaymentStatus.AUTHORIZED,
                RidePaymentStatus.PENDING,
                RidePaymentStatus.SUCCEEDED,
              ],
            },
          },
        ],
      },

      select: {
        id: true,
      },
    });

  if (conflictingPayment) {
    return {
      ok: false,
      outcome: "REVIEW_REQUIRED",
      reason: "Another payment exists for this ride.",
    } as const;
  }

  // An expired, unresolved tip becomes a no-tip decision.
  // Never overwrite a tip that was already selected.
  if (payment.tipStatus === TipStatus.ELIGIBLE) {
    const claim = await prisma.ridePayment.updateMany({
      where: {
        id: payment.id,
        rideId: payment.rideId,
        riderId: payment.riderId,
        provider: "STRIPE",
        paymentType: PaymentType.CARD,

        capturedAt: null,
        stripePaymentIntentId: args.expectedIntentId ?? { not: null },
        updatedAt: args.expectedUpdatedAt,

        status: {
          in: [
            RidePaymentStatus.AUTHORIZED,
            RidePaymentStatus.PENDING,
          ],
        },

        tipStatus: TipStatus.ELIGIBLE,
        finalAmountCents: finalFareCents,

        tipEligibleUntil: {
          lte: now,
        },

        refunds: { none: {} },
        disputes: { none: {} },

        ride: {
          status: RideStatus.COMPLETED,
          driverId: { not: null },
          tripCompletedAt: {
            gte: activationCutoff,
            lte: now,
          },
        },
      },

      data: {
        tipStatus: TipStatus.SKIPPED,
        tipSkippedAt: now,
        tipAmountCents: 0,
        tipPercent: null,
        tipSelectedAt: null,
      },
    });

    if (claim.count !== 1) {
      return {
        ok: true,
        outcome: "SKIPPED",
        reason: "Payment state changed during finalization.",
      } as const;
    }
  }

  // PENDING preserves an already selected tip.
  // SKIPPED captures the final fare without a tip.
  //
  // All Stripe capture and accounting logic remains
  // in the existing shared capture function.
  const capture = await captureFinalCardPayment({
    expectedIntentId: args.expectedIntentId,
    riderId: payment.riderId,
    rideId: payment.rideId,
    paymentId: payment.id,
  });

  if (capture.ok === true) {
    return {
      ok: true,
      outcome: "CAPTURED",
      rideId: payment.rideId,
      paymentId: payment.id,
      capturedAmountCents: capture.capturedAmountCents,
      finalFareCents: capture.finalFareCents,
      tipAmountCents: capture.tipAmountCents,
    } as const;
  }

  // Another request or webhook may have confirmed
  // the payment before the shared function started.
  if (capture.status === 404) {
    const current = await prisma.ridePayment.findUnique({
      where: {
        id: payment.id,
      },

      select: {
        status: true,
        capturedAt: true,
        stripePaymentIntentId: true,
        stripeChargeId: true,
      },
    });

    if (
      current?.status === RidePaymentStatus.SUCCEEDED &&
      current.capturedAt &&
      current.stripePaymentIntentId &&
      current.stripeChargeId
    ) {
      return {
        ok: true,
        outcome: "ALREADY_CONFIRMED",
        paymentId: payment.id,
      } as const;
    }
  }

  // Never automatically create a replacement charge.
  // Preserve the existing payment and tip decision
  // for reconciliation or controlled retry.
  return {
    ok: false,
    outcome: "REVIEW_REQUIRED",
    rideId: payment.rideId,
    paymentId: payment.id,
    reason: capture.error,
    needsFallbackCharge:
      capture.needsFallbackCharge === true,
  } as const;
}
