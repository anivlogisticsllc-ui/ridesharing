
// lib/location/authorizeLiveLocation.ts

import { LocationSource, RideStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";

type AuthorizationInput = {
  rideId: string;
  userId: string;
  role: UserRole;
  source: LocationSource;
};

type AuthorizationResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

export async function authorizeLiveLocation({
  rideId,
  userId,
  role,
  source,
}: AuthorizationInput): Promise<AuthorizationResult> {
  const ride = await prisma.ride.findUnique({
    where: { id: rideId },
    select: {
      id: true,
      status: true,
      riderId: true,
      driverId: true,
      bookings: {
        where: {
          riderId: userId,
          status: "ACCEPTED",
        },
        select: { id: true },
        take: 1,
      },
    },
  });

  if (!ride) {
    return {
      ok: false,
      status: 404,
      error: "Ride not found.",
    };
  }

  if (source === LocationSource.RIDER) {
    if (role !== UserRole.RIDER) {
      return {
        ok: false,
        status: 403,
        error: "Only riders can update rider location.",
      };
    }

    const isAssignedRider =
      ride.riderId === userId ||
      ride.bookings.length > 0;

    if (!isAssignedRider) {
      return {
        ok: false,
        status: 403,
        error: "You are not assigned to this ride.",
      };
    }

    if (ride.status !== RideStatus.ACCEPTED) {
      return {
        ok: false,
        status: 409,
        error: "Rider location sharing is not active.",
      };
    }

    return { ok: true };
  }

  if (source === LocationSource.VEHICLE) {
    if (role !== UserRole.DRIVER || ride.driverId !== userId) {
      return {
        ok: false,
        status: 403,
        error: "Only the assigned driver can update vehicle location.",
      };
    }

    if (
      ride.status !== RideStatus.ACCEPTED &&
      ride.status !== RideStatus.IN_ROUTE
    ) {
      return {
        ok: false,
        status: 409,
        error: "Vehicle location sharing is not active.",
      };
    }

    return { ok: true };
  }

  return {
    ok: false,
    status: 400,
    error: "Invalid location source.",
  };
}
