// app/api/mobile/rider/activity/route.ts

import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { BookingStatus, RideStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};

type ActiveRide = {
  rideId: string;
  bookingId: string | null;
  bookingStatus: string;
  rideStatus: string;
  conversationId: string | null;
  departureTime: string;
  tripStartedAt: string | null;
};

type ApiResponse =
  | {
      ok: true;
      activeRide: ActiveRide | null;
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

async function getMobileRiderId(
  req: NextRequest,
  secret: Uint8Array
): Promise<string | null> {
  const authorization = req.headers.get("authorization") ?? "";

  if (!authorization.startsWith("Bearer ")) {
    return null;
  }

  const token = authorization.slice("Bearer ".length).trim();

  if (!token) {
    return null;
  }

  try {
    const { payload } = await jwtVerify(token, secret);

    if (
      payload.role !== "RIDER" ||
      typeof payload.sub !== "string" ||
      !payload.sub
    ) {
      return null;
    }

    return payload.sub;
  } catch {
    return null;
  }
}

function ridePriority(status: string): number {
  if (status === RideStatus.IN_ROUTE) return 20;
  if (status === RideStatus.ACCEPTED) return 10;
  return 0;
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: corsHeaders,
  });
}

export async function GET(req: NextRequest) {
  try {
    const jwtSecret = process.env.MOBILE_JWT_SECRET;

    if (!jwtSecret) {
      console.error(
        "[mobile/rider/activity] MOBILE_JWT_SECRET is not configured"
      );

      return respond(
        { ok: false, error: "Mobile authentication is unavailable." },
        500
      );
    }

    const riderId = await getMobileRiderId(
      req,
      new TextEncoder().encode(jwtSecret)
    );

    if (!riderId) {
      return respond(
        { ok: false, error: "Not authenticated as a rider." },
        401
      );
    }

    const bookings = await prisma.booking.findMany({
      where: {
        riderId,
        status: BookingStatus.ACCEPTED,
        ride: {
          status: {
            in: [RideStatus.ACCEPTED, RideStatus.IN_ROUTE],
          },
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 5,
      select: {
        id: true,
        status: true,
        conversation: {
          select: {
            id: true,
          },
        },
        ride: {
          select: {
            id: true,
            status: true,
            departureTime: true,
            tripStartedAt: true,
          },
        },
      },
    });

    const rideOnly = await prisma.ride.findMany({
      where: {
        riderId,
        status: {
          in: [RideStatus.ACCEPTED, RideStatus.IN_ROUTE],
        },
        bookings: {
          none: {},
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 5,
      select: {
        id: true,
        status: true,
        departureTime: true,
        tripStartedAt: true,
      },
    });

    const candidates: ActiveRide[] = [
      ...bookings.map(
        (booking): ActiveRide => ({
          rideId: booking.ride.id,
          bookingId: booking.id,
          bookingStatus: booking.status,
          rideStatus: booking.ride.status,
          conversationId: booking.conversation?.id ?? null,
          departureTime: booking.ride.departureTime.toISOString(),
          tripStartedAt:
            booking.ride.tripStartedAt?.toISOString() ?? null,
        })
      ),
      ...rideOnly.map(
        (ride): ActiveRide => ({
          rideId: ride.id,
          bookingId: null,
          bookingStatus: BookingStatus.PENDING,
          rideStatus: ride.status,
          conversationId: null,
          departureTime: ride.departureTime.toISOString(),
          tripStartedAt: ride.tripStartedAt?.toISOString() ?? null,
        })
      ),
    ];

    // Preserve the existing selection order:
    // IN_ROUTE first, then the latest departure within each status.
    candidates.sort((a, b) => {
      const priorityDifference =
        ridePriority(b.rideStatus) - ridePriority(a.rideStatus);

      if (priorityDifference !== 0) {
        return priorityDifference;
      }

      return (
        Date.parse(b.departureTime) - Date.parse(a.departureTime)
      );
    });

    return respond({
      ok: true,
      activeRide: candidates[0] ?? null,
    });
  } catch (error) {
    console.error("[mobile/rider/activity] GET failed:", error);

    return respond(
      { ok: false, error: "Failed to load rider activity." },
      500
    );
  }
}