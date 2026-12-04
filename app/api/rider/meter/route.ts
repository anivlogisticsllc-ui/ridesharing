import { BookingStatus } from "@prisma/client";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import { NextRequest, NextResponse } from "next/server";

import { getRideMeter } from "@/lib/meter/meterService";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store",
};

async function getRiderId(req: NextRequest): Promise<string | null> {
  const authorization = req.headers.get("authorization");

  if (authorization !== null) {
    const token = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1];
    const secret = process.env.MOBILE_JWT_SECRET;

    if (!token || !secret) return null;

    try {
      const { payload } = await jwtVerify(
        token,
        new TextEncoder().encode(secret)
      );

      return payload.role === "RIDER" && payload.sub ? payload.sub : null;
    } catch {
      return null;
    }
  }

  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: unknown; role?: unknown } | undefined;

  return user?.role === "RIDER" && typeof user.id === "string" && user.id
    ? user.id
    : null;
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers });
}

export async function GET(req: NextRequest) {
  try {
    const riderId = await getRiderId(req);
    if (!riderId) {
      return NextResponse.json(
        { ok: false, error: "Rider authentication required." },
        { status: 401, headers }
      );
    }

    const rideId = req.nextUrl.searchParams.get("rideId")?.trim();
    if (!rideId) {
      return NextResponse.json(
        { ok: false, error: "rideId is required." },
        { status: 400, headers }
      );
    }

    const ride = await prisma.ride.findFirst({
      where: {
        id: rideId,
        OR: [
          { riderId },
          {
            bookings: {
              some: {
                riderId,
                status: {
                  in: [
                    BookingStatus.ACCEPTED,
                    BookingStatus.COMPLETED,
                  ],
                },
              },
            },
          },
        ],
      },
      select: { id: true },
    });

    if (!ride) {
      return NextResponse.json(
        { ok: false, error: "Ride not found." },
        { status: 404, headers }
      );
    }

    const meter = await getRideMeter(ride.id);
    if (!meter) {
      return NextResponse.json(
        { ok: false, error: "Ride meter not available." },
        { status: 404, headers }
      );
    }

    return NextResponse.json({ ok: true, meter }, { headers });
  } catch (error) {
    console.error("[rider/meter] GET failed:", error);

    return NextResponse.json(
      { ok: false, error: "Failed to load ride meter." },
      { status: 500, headers }
    );
  }
}