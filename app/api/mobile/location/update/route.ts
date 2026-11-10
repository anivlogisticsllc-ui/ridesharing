// app/api/mobile/location/update/route.ts

import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import { LocationSource, UserRole } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { authorizeLiveLocation } from "@/lib/location/authorizeLiveLocation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};

type RequestBody = {
  rideId?: unknown;
  source?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  accuracyMeters?: unknown;
  headingDegrees?: unknown;
  speedMetersSec?: unknown;
};

type AuthenticatedUser = {
  userId: string;
  role: UserRole;
};

type ApiResponse =
  | {
      ok: true;
      rideId: string;
      source: LocationSource;
      recordedAt: string;
    }
  | {
      ok: false;
      error: string;
    };

function respond(body: ApiResponse, status = 200) {
  return NextResponse.json(body, { status, headers: corsHeaders });
}

function validNumber(value: unknown, min: number, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= min &&
    value <= max
  );
}

function optionalNumber(
  value: unknown,
  min: number,
  max: number
): number | null | undefined {
  if (value === undefined || value === null) return null;
  return validNumber(value, min, max) ? value : undefined;
}

function asRole(value: unknown): UserRole | null {
  if (value === UserRole.RIDER) return UserRole.RIDER;
  if (value === UserRole.DRIVER) return UserRole.DRIVER;
  return null;
}

async function authenticate(
  req: NextRequest
): Promise<AuthenticatedUser | null> {
  const authorization = req.headers.get("authorization") ?? "";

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
      if (typeof userId !== "string" || !userId || !role) return null;
      return { userId, role };
    } catch {
      return null;
    }
  }

  const session = await getServerSession(authOptions);
  const userId = (session?.user as { id?: unknown } | undefined)?.id;
  const role = asRole(
    (session?.user as { role?: unknown } | undefined)?.role
  );
  if (typeof userId !== "string" || !userId || !role) return null;
  return { userId, role };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

export async function POST(req: NextRequest) {
  try {
    const user = await authenticate(req);
    if (!user) {
      return respond({ ok: false, error: "Not authenticated." }, 401);
    }

    let body: RequestBody;
    try {
      body = (await req.json()) as RequestBody;
    } catch {
      return respond({ ok: false, error: "Invalid JSON request body." }, 400);
    }

    const {
      rideId,
      source,
      latitude,
      longitude,
      accuracyMeters,
      headingDegrees,
      speedMetersSec,
    } = body;

    if (typeof rideId !== "string" || !rideId.trim()) {
      return respond({ ok: false, error: "rideId is required." }, 400);
    }
    if (source !== LocationSource.RIDER && source !== LocationSource.VEHICLE) {
      return respond({ ok: false, error: "Invalid location source." }, 400);
    }
    if (
      !validNumber(latitude, -90, 90) ||
      !validNumber(longitude, -180, 180)
    ) {
      return respond({ ok: false, error: "Invalid GPS coordinates." }, 400);
    }

    const accuracy = optionalNumber(accuracyMeters, 0, 100000);
    const heading = optionalNumber(headingDegrees, 0, 360);
    const speed = optionalNumber(speedMetersSec, 0, 200);
    if (accuracy === undefined || heading === undefined || speed === undefined) {
      return respond({ ok: false, error: "Invalid GPS metadata." }, 400);
    }

    const cleanRideId = rideId.trim();
    const permission = await authorizeLiveLocation({
      rideId: cleanRideId,
      userId: user.userId,
      role: user.role,
      source,
    });
    if (!permission.ok) {
      return respond({ ok: false, error: permission.error }, permission.status);
    }

    const recordedAt = new Date();

    // The Ride row lock makes the status check and GPS writes atomic
    // relative to ride transitions that update the same Ride row.
    // A successful live upsert also appends one history record.
    // Each source has its own table and unique rideId constraint.
    const updatedRows = source === LocationSource.RIDER
      ? await prisma.$queryRaw<Array<{ id: string }>>`
          WITH eligible_ride AS MATERIALIZED (
            SELECT r."id"
            FROM "Ride" AS r
            WHERE r."id" = ${cleanRideId}
              AND r."status" = 'ACCEPTED'::"RideStatus"
            FOR UPDATE OF r
          ),
          live_write AS (
            INSERT INTO "RiderLiveLocation" (
              "id", "rideId", "latitude", "longitude",
              "accuracyMeters", "headingDegrees", "speedMetersSec",
              "recordedAt", "updatedAt"
            )
            SELECT
              'loc_' || md5(random()::text || clock_timestamp()::text),
              er."id", ${latitude}, ${longitude}, ${accuracy},
              ${heading}, ${speed}, ${recordedAt}, NOW()
            FROM eligible_ride AS er
            ON CONFLICT ("rideId") DO UPDATE SET
              "latitude" = EXCLUDED."latitude",
              "longitude" = EXCLUDED."longitude",
              "accuracyMeters" = EXCLUDED."accuracyMeters",
              "headingDegrees" = EXCLUDED."headingDegrees",
              "speedMetersSec" = EXCLUDED."speedMetersSec",
              "recordedAt" = EXCLUDED."recordedAt",
              "updatedAt" = NOW()
            RETURNING "id", "rideId"
          ),
          history_write AS (
            INSERT INTO "RideLocationHistory" (
              "id", "rideId", "source", "latitude", "longitude",
              "accuracyMeters", "headingDegrees", "speedMetersSec",
              "recordedAt", "createdAt"
            )
            SELECT
              'hist_' || md5(random()::text || clock_timestamp()::text),
              lw."rideId", 'RIDER'::"LocationSource",
              ${latitude}, ${longitude}, ${accuracy},
              ${heading}, ${speed}, ${recordedAt}, NOW()
            FROM live_write AS lw
            RETURNING "id"
          )
          SELECT lw."id"
          FROM live_write AS lw
          JOIN history_write AS hw ON TRUE
        `
      : await prisma.$queryRaw<Array<{ id: string }>>`
          WITH eligible_ride AS MATERIALIZED (
            SELECT r."id"
            FROM "Ride" AS r
            WHERE r."id" = ${cleanRideId}
              AND r."status" IN (
                'ACCEPTED'::"RideStatus",
                'IN_ROUTE'::"RideStatus"
              )
            FOR UPDATE OF r
          ),
          live_write AS (
            INSERT INTO "VehicleLiveLocation" (
              "id", "rideId", "latitude", "longitude",
              "accuracyMeters", "headingDegrees", "speedMetersSec",
              "recordedAt", "updatedAt"
            )
            SELECT
              'loc_' || md5(random()::text || clock_timestamp()::text),
              er."id", ${latitude}, ${longitude}, ${accuracy},
              ${heading}, ${speed}, ${recordedAt}, NOW()
            FROM eligible_ride AS er
            ON CONFLICT ("rideId") DO UPDATE SET
              "latitude" = EXCLUDED."latitude",
              "longitude" = EXCLUDED."longitude",
              "accuracyMeters" = EXCLUDED."accuracyMeters",
              "headingDegrees" = EXCLUDED."headingDegrees",
              "speedMetersSec" = EXCLUDED."speedMetersSec",
              "recordedAt" = EXCLUDED."recordedAt",
              "updatedAt" = NOW()
            RETURNING "id", "rideId"
          ),
          history_write AS (
            INSERT INTO "RideLocationHistory" (
              "id", "rideId", "source", "latitude", "longitude",
              "accuracyMeters", "headingDegrees", "speedMetersSec",
              "recordedAt", "createdAt"
            )
            SELECT
              'hist_' || md5(random()::text || clock_timestamp()::text),
              lw."rideId", 'VEHICLE'::"LocationSource",
              ${latitude}, ${longitude}, ${accuracy},
              ${heading}, ${speed}, ${recordedAt}, NOW()
            FROM live_write AS lw
            RETURNING "id"
          )
          SELECT lw."id"
          FROM live_write AS lw
          JOIN history_write AS hw ON TRUE
        `;

    if (updatedRows.length === 0) {
      return respond({ ok: false, error: "Location sharing has stopped." }, 409);
    }

    return respond({
      ok: true,
      rideId: cleanRideId,
      source,
      recordedAt: recordedAt.toISOString(),
    });
  } catch (error) {
    console.error("[mobile/location/update] error:", error);
    return respond({ ok: false, error: "Failed to update live location." }, 500);
  }
}
