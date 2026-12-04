
// lib/meter/startRideMeter.ts

import {
  BookingStatus,
  Prisma,
  RideStatus,
  UserRole,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { guardMembership } from "@/lib/guardMembership";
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
          status: RideStatus;
          tripStartedAt: Date | null;
        }>
      >(Prisma.sql`
        SELECT "id", "status", "tripStartedAt"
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

      const acceptedBooking = await tx.booking.findFirst({
        where: {
          rideId,
          status: BookingStatus.ACCEPTED,
        },
        select: { id: true },
      });

      if (!acceptedBooking) {
        return failure(
          400,
          "Cannot start route: no accepted booking found for this ride."
        );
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
          rideId,

          baseFareCents:
            DEFAULT_METER_RATES.baseFareCents,
          perMinuteCents:
            DEFAULT_METER_RATES.perMinuteCents,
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
