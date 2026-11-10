
import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import {
  BookingStatus,
  LocationSource,
  RideStatus,
  UserRole,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};

type AuthenticatedUser = {
  userId: string;
  role: UserRole;
};

type RequestBody = {
  rideId?: unknown;
  source?: unknown;
};

type ApiResponse =
  | {
      ok: true;
      rideId: string;
      stoppedSources: LocationSource[];
      deletedCount: number;
    }
  | {
      ok: false;
      error: string;
    };

function respond(body: ApiResponse, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: corsHeaders,
  });
}

function asRole(value: unknown): UserRole | null {
  if (value === UserRole.RIDER) return UserRole.RIDER;
  if (value === UserRole.DRIVER) return UserRole.DRIVER;
  return null;
}

async function authenticate(
  req: NextRequest
): Promise<AuthenticatedUser | null> {
  const authorization =
    req.headers.get("authorization") ?? "";

  if (authorization.startsWith("Bearer ")) {
    const token = authorization.slice(7).trim();
    const jwtSecret = process.env.MOBILE_JWT_SECRET;

    if (!token || !jwtSecret) return null;

    try {
      const verified = await jwtVerify(
        token,
        new TextEncoder().encode(jwtSecret)
      );

      const userId = verified.payload.sub;
      const role = asRole(verified.payload.role);

      if (typeof userId !== "string" || !userId || !role) {
        return null;
      }

      return { userId, role };
    } catch {
      return null;
    }
  }

  const session = await getServerSession(authOptions);

  const userId = (
    session?.user as { id?: unknown } | undefined
  )?.id;

  const role = asRole(
    (session?.user as { role?: unknown } | undefined)?.role
  );

  if (typeof userId !== "string" || !userId || !role) {
    return null;
  }

  return { userId, role };
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function POST(req: NextRequest) {
  try {
    const user = await authenticate(req);

    if (!user) {
      return respond(
        { ok: false, error: "Not authenticated." },
        401
      );
    }

    let body: RequestBody;

    try {
      body = (await req.json()) as RequestBody;
    } catch {
      return respond(
        { ok: false, error: "Invalid JSON request body." },
        400
      );
    }

    const rideId =
      typeof body.rideId === "string"
        ? body.rideId.trim()
        : "";

    if (!rideId) {
      return respond(
        { ok: false, error: "rideId is required." },
        400
      );
    }

    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true,
        status: true,
        riderId: true,
        driverId: true,
        bookings: {
          where: {
            riderId: user.userId,
            status: BookingStatus.ACCEPTED,
          },
          select: { id: true },
          take: 1,
        },
      },
    });

    if (!ride) {
      return respond(
        { ok: false, error: "Ride not found." },
        404
      );
    }

    const isDriver =
      user.role === UserRole.DRIVER &&
      ride.driverId === user.userId;

    const isRider =
      user.role === UserRole.RIDER &&
      (ride.riderId === user.userId ||
        ride.bookings.length > 0);

    if (!isDriver && !isRider) {
      return respond(
        {
          ok: false,
          error: "You are not assigned to this ride.",
        },
        403
      );
    }

    let sources: LocationSource[];

    if (body.source === LocationSource.RIDER) {
      if (!isRider) {
        return respond(
          {
            ok: false,
            error: "Only the assigned rider can stop rider GPS.",
          },
          403
        );
      }

      sources = [LocationSource.RIDER];
    } else if (body.source === LocationSource.VEHICLE) {
      if (!isDriver) {
        return respond(
          {
            ok: false,
            error: "Only the assigned driver can stop vehicle GPS.",
          },
          403
        );
      }

      sources = [LocationSource.VEHICLE];
    } else if (
      body.source === undefined ||
      body.source === null
    ) {
      if (!isDriver) {
        return respond(
          {
            ok: false,
            error: "Only the assigned driver can stop all tracking.",
          },
          403
        );
      }

      if (
        ride.status === RideStatus.ACCEPTED ||
        ride.status === RideStatus.IN_ROUTE
      ) {
        return respond(
          {
            ok: false,
            error: "Cannot stop all tracking while ride is active.",
          },
          409
        );
      }

      sources = [
        LocationSource.RIDER,
        LocationSource.VEHICLE,
      ];
    } else {
      return respond(
        { ok: false, error: "Invalid location source." },
        400
      );
    }

    // Remove only the live GPS records.
    // Historical GPS records remain untouched.
    let deletedCount = 0;

    if (
      sources.includes(LocationSource.RIDER) &&
      sources.includes(LocationSource.VEHICLE)
    ) {
      deletedCount = await prisma.$transaction(
        async (tx) => {
          const riderResult =
            await tx.riderLiveLocation.deleteMany({
              where: { rideId },
            });

          const vehicleResult =
            await tx.vehicleLiveLocation.deleteMany({
              where: { rideId },
            });

          return riderResult.count + vehicleResult.count;
        }
      );
    } else if (sources.includes(LocationSource.RIDER)) {
      const result =
        await prisma.riderLiveLocation.deleteMany({
          where: { rideId },
        });

      deletedCount = result.count;
    } else {
      const result =
        await prisma.vehicleLiveLocation.deleteMany({
          where: { rideId },
        });

      deletedCount = result.count;
    }

    return respond({
      ok: true,
      rideId,
      stoppedSources: sources,
      deletedCount,
    });
  } catch (error) {
    console.error(
      "[mobile/location/stop] error:",
      error
    );

    return respond(
      {
        ok: false,
        error: "Failed to stop live location sharing.",
      },
      500
    );
  }
}
