
// lib/meter/startRideMeter.ts

import {
  BookingStatus,
  PaymentType,
  Prisma,
  RidePaymentStatus,
  RideStatus,
  UserRole,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { guardMembership } from "@/lib/guardMembership";
import { pricingEvent, testMinute } from "@/lib/meter/testMode";
import { DEFAULT_METER_RATES } from "@/lib/meter/calculateFare";

export type StartRideMeterResult =
  | {
      ok: true;
      rideId: string;
      startedAt: Date;
      alreadyStarted: boolean;
    }
  | {
      ok: false;
      status: number;
      error: string;
    };

type StartRideMeterInput = {
  driverId: string;
  rideId: string;
};

function failure(
  status: number,
  error: string
): StartRideMeterResult {
  return { ok: false, status, error };
}

/**
 * Starts the single authoritative backend RideMeter.
 *
 * Both web and mobile driver endpoints should call this service.
 *
 * The service:
 * - Validates driver verification and membership.
 * - Confirms the assigned driver and accepted booking.
 * - Verifies card authorization before starting the meter.
 * - Prevents concurrent ride starts for the same driver.
 * - Transitions ACCEPTED -> IN_ROUTE.
 * - Creates one RideMeter record for the ride.
 * - Stops rider live GPS sharing.
 * - Preserves vehicle location and location history.
 */
export async function startRideMeter(
  input: StartRideMeterInput
): Promise<StartRideMeterResult> {
  const driverId = input.driverId?.trim();
  const rideId = input.rideId?.trim();

  if (!driverId) {
    return failure(401, "Driver authentication is required.");
  }

  if (!rideId) {
    return failure(400, "rideId is required.");
  }

  // These checks happen before the transaction to avoid
  // holding database locks during membership validation.
  const [profile, gate] = await Promise.all([
    prisma.driverProfile.findUnique({
      where: { userId: driverId },
      select: { verificationStatus: true },
    }),

    guardMembership({
      userId: driverId,
      role: UserRole.DRIVER,
      allowTrial: true,
    }),
  ]);

  if (!profile) {
    return failure(
      403,
      "Driver profile missing. Complete driver setup first."
    );
  }

  if (profile.verificationStatus !== "APPROVED") {
    return failure(
      403,
      `Driver verification required. Status: ${profile.verificationStatus}`
    );
  }

  if (!gate.ok) {
    return failure(
      403,
      gate.error || "Membership required."
    );
  }

  return prisma.$transaction(
    async (tx): Promise<StartRideMeterResult> => {
      /*
       * Lock the driver's User row.
       *
       * This serializes meter-start requests for the same
       * driver, including requests for different rides.
       *
       * All callers must use this service for the locking
       * guarantee to apply.
       */
      const driverRows = await tx.$queryRaw<
        Array<{ id: string; role: UserRole }>
      >(Prisma.sql`
        SELECT "id", "role"
        FROM "User"
        WHERE "id" = ${driverId}
        FOR UPDATE
      `);

      const driver = driverRows[0];

      if (!driver) {
        return failure(404, "Driver account not found.");
      }

      if (driver.role !== UserRole.DRIVER) {
        return failure(
          403,
          "Only driver accounts can start rides."
        );
      }

      /*
       * Lock the requested ride and verify ownership.
       */
      const rideRows = await tx.$queryRaw<
        Array<{
          id: string;
          riderId: string | null;
          status: RideStatus;
          tripStartedAt: Date | null;
        }>
      >(Prisma.sql`
        SELECT "id", "riderId", "status", "tripStartedAt"
        FROM "Ride"
        WHERE "id" = ${rideId}
          AND "driverId" = ${driverId}
        FOR UPDATE
      `);

      const ride = rideRows[0];

      if (!ride) {
        return failure(
          404,
          "Ride not found for this driver."
        );
      }

      /*
       * Idempotent start:
       * Repeated requests for an already-running ride
       * return its existing meter start timestamp.
       */
      if (
        ride.status === RideStatus.IN_ROUTE &&
        ride.tripStartedAt !== null
      ) {
        const existingMeter = await tx.rideMeter.findUnique({
          where: { rideId },
          select: {
            startedAt: true,
            stoppedAt: true,
          },
        });

        if (
        !existingMeter ||
        !existingMeter.startedAt ||
        existingMeter.stoppedAt
        ) {
        return failure(
            409,
            "Ride is active but its meter is missing, not started, or stopped."
        );
        }
        return {
          ok: true,
          rideId,
          startedAt: existingMeter.startedAt,
          alreadyStarted: true,
        };
      }

      if (
        ride.status !== RideStatus.ACCEPTED ||
        ride.tripStartedAt !== null
      ) {
        return failure(
          409,
          `Ride must be ACCEPTED to start. Current status: ${ride.status}`
        );
      }

      /*
       * The driver lock serializes start requests from
       * callers using this service.
       */
      const otherActive = await tx.ride.findFirst({
        where: {
          driverId,
          status: RideStatus.IN_ROUTE,
          id: { not: rideId },
        },
        select: { id: true },
      });

      if (otherActive) {
        return failure(
          409,
          "You already have a ride in progress. Complete it before starting another."
        );
      }


const acceptedBookings = await tx.booking.findMany({
  where: {
    rideId,
    status: BookingStatus.ACCEPTED,
  },
  take: 2,
  select: {
    id: true,
    riderId: true,
    paymentType: true,
  },
});

if (acceptedBookings.length === 0) {
  return failure(
    400,
    "Cannot start route: no accepted booking found for this ride."
  );
}

if (acceptedBookings.length > 1) {
  return failure(
    409,
    "Multiple accepted bookings exist for this ride. Manual review is required."
  );
}

      const acceptedBooking = acceptedBookings[0];

      if (
        !ride.riderId ||
        !acceptedBooking.riderId ||
        ride.riderId !== acceptedBooking.riderId
      ) {
        return failure(
          409,
          "Ride and booking rider identities do not match."
        );
      }

      /*
      * Preserve the existing default payment policy:
      * missing payment type is treated as CARD.
      *
      * Normal CASH rides do not require Stripe authorization.
      */
      const paymentType =
        acceptedBooking.paymentType ?? PaymentType.CARD;

      if (paymentType === PaymentType.CARD) {
        const cardPayments = await tx.ridePayment.findMany({
          where: {
            rideId,
            OR: [
              { paymentType: PaymentType.CARD },
              { stripePaymentIntentId: { not: null } },
              {
                paymentType: null,
                provider: "STRIPE",
              },
            ],
          },
          take: 2,
          select: {
            id: true,
            riderId: true,
            provider: true,
            paymentType: true,
            status: true,
            currency: true,
            capturedAt: true,
            amountCents: true,
            stripePaymentIntentId: true,
          },
        });

        if (cardPayments.length === 0) {
          return failure(
            402,
            "Card authorization is required before starting the meter."
          );
        }

        if (cardPayments.length > 1) {
          return failure(
            409,
            "Multiple card payment records exist. Manual reconciliation is required."
          );
        }

        const payment = cardPayments[0];

        if (
          payment.riderId !== acceptedBooking.riderId ||
          payment.provider !== "STRIPE" ||
          payment.paymentType !== PaymentType.CARD ||
          payment.capturedAt !== null ||
          !payment.stripePaymentIntentId ||
          !Number.isSafeInteger(payment.amountCents) ||
          payment.amountCents <= 0 ||
          (
            payment.status !== RidePaymentStatus.AUTHORIZED &&
            payment.status !== RidePaymentStatus.PENDING
          )
        ) {
          return failure(
            409,
            "The existing card payment is not valid for starting this ride."
          );
        }

        /*
        * Verify the actual Stripe authorization.
        *
        * Never create, capture, cancel or replace a payment
        * from the meter-start service.
        */
        try {
          const pi = await stripe.paymentIntents.retrieve(
            payment.stripePaymentIntentId,
            {},
            {
              timeout: 5000,
              maxNetworkRetries: 0,
            }
          );

          if (
            pi.metadata.rideId !== rideId ||
            pi.metadata.bookingId !== acceptedBooking.id ||
            pi.metadata.riderId !== acceptedBooking.riderId ||
            pi.capture_method !== "manual" ||
            pi.currency.toLowerCase() !==
              payment.currency.toLowerCase()
          ) {
            return failure(
              409,
              "Stripe authorization identity does not match this ride."
            );
          }

          if (
            pi.status !== "requires_capture" ||
            pi.amount_received !== 0 ||
            pi.amount_capturable !== payment.amountCents
          ) {
            console.warn(
              "[startRideMeter] Invalid Stripe authorization:",
              {
                rideId,
                paymentIntentId: pi.id,
                stripeStatus: pi.status,
                expectedAmountCents: payment.amountCents,
                capturableAmountCents: pi.amount_capturable,
              }
            );

            return failure(
              402,
              "Card authorization is no longer valid. Resolve payment before starting the meter."
            );
          }
        } catch (error) {
          console.error(
            "[startRideMeter] Stripe authorization verification failed:",
            error
          );

          return failure(
            502,
            "Unable to verify card authorization. Please try again."
          );
        }
      }


      /*
       * Detect inconsistent meter state before changing
       * the ride status.
       */
      const existingMeter = await tx.rideMeter.findUnique({
        where: { rideId },
        select: { id: true },
      });

      if (existingMeter) {
        return failure(
          409,
          "A meter already exists for this ride, but the ride is not in progress."
        );
      }

      const testEventId = await pricingEvent(tx, ride.riderId, driverId);
      const now = new Date();

      const updated = await tx.ride.updateMany({
        where: {
          id: rideId,
          driverId,
          status: RideStatus.ACCEPTED,
          tripStartedAt: null,
        },
        data: {
          status: RideStatus.IN_ROUTE,
          tripStartedAt: now,
        },
      });

      if (updated.count !== 1) {
        return failure(
          409,
          "Ride status changed before the meter could start."
        );
      }

      /*
       * Create the authoritative backend meter.
       *
       * Rates are captured when the ride starts.
       * Future admin rate changes will not retroactively
       * change an already-started ride.
       */
      await tx.rideMeter.create({
        data: {
          rideId, testEventId,

          baseFareCents:
            DEFAULT_METER_RATES.baseFareCents,
          perMinuteCents:
            testEventId ? testMinute : DEFAULT_METER_RATES.perMinuteCents,
          perMileCents:
            DEFAULT_METER_RATES.perMileCents,

          distanceMiles: 0,
          elapsedSeconds: 0,
          fareCents:
            DEFAULT_METER_RATES.baseFareCents,

          startedAt: now,
          stoppedAt: null,

          lastLatitude: null,
          lastLongitude: null,
          lastGpsRecordedAt: null,
        },
      });

      /*
       * Rider GPS sharing ends when the meter starts.
       *
       * VehicleLiveLocation and RideLocationHistory
       * are intentionally preserved.
       */
      await tx.riderLiveLocation.deleteMany({
        where: { rideId },
      });

      return {
        ok: true,
        rideId,
        startedAt: now,
        alreadyStarted: false,
      };
    },
    {
      maxWait: 5000,
      timeout: 15000,
    }
  );
}
