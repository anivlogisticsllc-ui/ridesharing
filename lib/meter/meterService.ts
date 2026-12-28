
import { RideStatus, type Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import {
  calculateFare,
  type MeterCalculationResult,
  type MeterRates,
} from "@/lib/meter/calculateFare";
import {
  calculateGpsDistance,
  type MeterGpsPoint,
} from "@/lib/meter/calculateGpsDistance";

type MeterDatabase = Prisma.TransactionClient;

export type MeterSnapshot = MeterCalculationResult & {
  rideId: string;
  startedAt: Date;
  stoppedAt: Date | null;
  rates: MeterRates;
  running: boolean;
};

export type MeterGpsUpdateResult = {
  updated: boolean;
  reason: string;
  meter: MeterSnapshot | null;
};

type MeterRecord = {
  rideId: string;
  baseFareCents: number;
  perMinuteCents: number;
  perMileCents: number;
  distanceMiles: number;
  elapsedSeconds: number;
  fareCents: number;
  lastLatitude: number | null;
  lastLongitude: number | null;
  lastGpsRecordedAt: Date | null;
  startedAt: Date | null;
  stoppedAt: Date | null;
};

function getRates(meter: MeterRecord): MeterRates {
  return {
    baseFareCents: meter.baseFareCents,
    perMinuteCents: meter.perMinuteCents,
    perMileCents: meter.perMileCents,
  };
}

function getSnapshot(
  meter: MeterRecord,
  asOf: Date = new Date()
): MeterSnapshot {
  if (!meter.startedAt) {
    throw new Error("Meter has not been started.");
  }

  const effectiveTime = meter.stoppedAt ?? asOf;

  const calculated = calculateFare({
    startedAt: meter.startedAt,
    asOf: effectiveTime,
    distanceMiles: meter.distanceMiles,
    rates: getRates(meter),
  });

  return {
    rideId: meter.rideId,
    ...calculated,
    startedAt: meter.startedAt,
    stoppedAt: meter.stoppedAt,
    rates: getRates(meter),
    running: meter.stoppedAt === null,
  };
}

/**
 * Read the authoritative meter state.
 *
 * Elapsed time is calculated from the server start timestamp,
 * so the fare continues increasing even without GPS updates.
 */
export async function getRideMeter(
  rideId: string
): Promise<MeterSnapshot | null> {
  const meter = await prisma.rideMeter.findUnique({
    where: { rideId },
  });

  if (!meter || !meter.startedAt) {
    return null;
  }

  return getSnapshot(meter);
}

/**
 * Persist current elapsed time and fare.
 *
 * This should be called by an authorized server endpoint.
 * The client must not supply fareCents or distanceMiles.
 */
export async function refreshRideMeter(
  rideId: string
): Promise<MeterSnapshot | null> {
  return prisma.$transaction(async (tx) => {
    const ride = await tx.ride.findUnique({
      where: { id: rideId },
      select: { status: true },
    });

    if (!ride) {
      return null;
    }

    const meter = await tx.rideMeter.findUnique({
      where: { rideId },
    });

    if (!meter || !meter.startedAt) {
      return null;
    }

    if (
      ride.status !== RideStatus.IN_ROUTE ||
      meter.stoppedAt !== null
    ) {
      return getSnapshot(meter);
    }

    const snapshot = getSnapshot(meter);

    await tx.rideMeter.update({
      where: { rideId },
      data: {
        elapsedSeconds: snapshot.elapsedSeconds,
        fareCents: snapshot.fareCents,
      },
    });

    return snapshot;
  });
}

/**
 * Process a vehicle GPS observation.
 *
 * This function is designed to be called from inside an
 * existing Prisma transaction that has already locked
 * the corresponding Ride row.
 *
 * Do not call this function concurrently without that lock.
 */
export async function processVehicleMeterGps(
  tx: MeterDatabase,
  rideId: string,
  currentPoint: MeterGpsPoint,
  asOf: Date = new Date()
): Promise<MeterGpsUpdateResult> {
  const ride = await tx.ride.findUnique({
    where: { id: rideId },
    select: {
      status: true,
      tripStartedAt: true,
    },
  });

  if (
    !ride ||
    ride.status !== RideStatus.IN_ROUTE ||
    !ride.tripStartedAt
  ) {
    return {
      updated: false,
      reason: "RIDE_NOT_IN_ROUTE",
      meter: null,
    };
  }

  const meter = await tx.rideMeter.findUnique({
    where: { rideId },
  });

  if (!meter || !meter.startedAt || meter.stoppedAt) {
    return {
      updated: false,
      reason: "METER_NOT_RUNNING",
      meter: null,
    };
  }

    const observationTime = new Date(currentPoint.recordedAt).getTime();
    const meterStartTime = meter.startedAt.getTime();

    if (
    !Number.isFinite(observationTime) ||
    observationTime < meterStartTime
    ) {
    return {
        updated: false,
        reason: "GPS_BEFORE_METER_START",
        meter: getSnapshot(meter, asOf),
    };
    }

  const previousPoint: MeterGpsPoint | null =
    meter.lastLatitude !== null &&
    meter.lastLongitude !== null &&
    meter.lastGpsRecordedAt !== null
      ? {
          latitude: meter.lastLatitude,
          longitude: meter.lastLongitude,
          recordedAt: meter.lastGpsRecordedAt,
        }
      : null;

  const result = calculateGpsDistance(
    previousPoint,
    currentPoint
  );

  if (!result.accepted) {
    return {
      updated: false,
      reason: result.reason,
      meter: getSnapshot(meter, asOf),
    };
  }

  const distanceMiles =
    meter.distanceMiles + result.distanceMiles;

  const calculated = calculateFare({
    startedAt: meter.startedAt,
    asOf,
    distanceMiles,
    rates: getRates(meter),
  });

  const updatedMeter = await tx.rideMeter.update({
    where: { rideId },
    data: {
      distanceMiles,
      elapsedSeconds: calculated.elapsedSeconds,
      fareCents: calculated.fareCents,
      ...(result.holdAnchor ? {} : {
        lastLatitude: currentPoint.latitude,
        lastLongitude: currentPoint.longitude,
        lastGpsRecordedAt: new Date(currentPoint.recordedAt),
      }),
    },
  });

  return {
    updated: true,
    reason: result.reason,
    meter: getSnapshot(updatedMeter, asOf),
  };
}
