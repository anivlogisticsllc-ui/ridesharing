import { allowVehicleFix, type PreviousFix } from "@/lib/vehiclePublisher";
// app/api/mobile/location/update/route.ts

import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import { LocationSource, UserRole } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { authorizeLiveLocation } from "@/lib/location/authorizeLiveLocation";
import { processVehicleMeterGps } from "@/lib/meter/meterService";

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
  fixAt?: unknown;
  nativeGps?: unknown;
  publisher?: unknown;
  claim?: unknown;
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


async function updateVehicleLocationAndMeter(input: {
  rideId: string;
  latitude: number;
  longitude: number;
  accuracy: number | null;
  heading: number | null;
  speed: number | null;
  recordedAt: Date;
  nativeGps: boolean;
  publisher: string;
  claim: boolean;
}): Promise<Array<{ id: string; standby?: boolean }>> {
  const {
    rideId,
    latitude,
    longitude,
    accuracy,
    heading,
    speed,
    recordedAt,
    nativeGps, publisher, claim,
  } = input;

  return prisma.$transaction(
    async (tx) => {
      // Lock the Ride row for the entire transaction.
      // This serializes vehicle GPS updates and ride transitions.
      const eligible = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT "id", "status"
        FROM "Ride"
        WHERE "id" = ${rideId}
          AND "status" IN (
            'ACCEPTED'::"RideStatus",
            'IN_ROUTE'::"RideStatus"
          )
        FOR UPDATE
      `;

      if (eligible.length === 0) {
        return [];
      }

      const [old] = await tx.$queryRaw<PreviousFix[]>`
        SELECT "gpsPublisher", "gpsBrowser", "gpsInTrip", "nativeGps",
          "latitude", "longitude", "recordedAt"
        FROM "VehicleLiveLocation" WHERE "rideId" = ${rideId}
      `;
      const inTrip = eligible[0].status === "IN_ROUTE";
      // Register an explicitly selected fallback without advancing the clock,
      // location, history or meter while the native phone is fresh.
      if (old?.nativeGps && !nativeGps && claim && recordedAt >= old.recordedAt &&
          recordedAt.getTime()-old.recordedAt.getTime()<25000) {
        await tx.$executeRaw`UPDATE "VehicleLiveLocation" SET "gpsBrowser"=${publisher}
          WHERE "rideId"=${rideId}`;
        return [{id:rideId,standby:true}];
      }
      if (!allowVehicleFix(old, { publisher, nativeGps, claim, inTrip, latitude, longitude, recordedAt })) return [];
      const browser = !nativeGps && claim ? publisher : old?.gpsBrowser ?? null;

      // Preserve the existing atomic live-location and
      // location-history write behavior.
      const updatedRows = await tx.$queryRaw<
        Array<{ id: string }>
      >`
        WITH live_write AS (
          INSERT INTO "VehicleLiveLocation" (
            "id", "rideId", "latitude", "longitude",
            "accuracyMeters", "headingDegrees", "speedMetersSec",
            "recordedAt", "updatedAt", "nativeGps", "gpsPublisher", "gpsBrowser", "gpsInTrip"
          )
          VALUES (
            'loc_' || md5(random()::text || clock_timestamp()::text),
            ${rideId}, ${latitude}, ${longitude},
            ${accuracy}, ${heading}, ${speed},
            ${recordedAt}, NOW(), ${nativeGps}, ${publisher}, ${browser}, ${inTrip}
          )
          ON CONFLICT ("rideId") DO UPDATE SET
            "latitude" = EXCLUDED."latitude",
            "longitude" = EXCLUDED."longitude",
            "accuracyMeters" = EXCLUDED."accuracyMeters",
            "headingDegrees" = EXCLUDED."headingDegrees",
            "speedMetersSec" = EXCLUDED."speedMetersSec",
            "recordedAt" = EXCLUDED."recordedAt",
            "updatedAt" = NOW(),
            "nativeGps" = EXCLUDED."nativeGps",
            "gpsPublisher" = EXCLUDED."gpsPublisher",
            "gpsBrowser" = EXCLUDED."gpsBrowser",
            "gpsInTrip" = EXCLUDED."gpsInTrip",
            "sharedRoute" = CASE WHEN "VehicleLiveLocation"."gpsPublisher" IS DISTINCT FROM EXCLUDED."gpsPublisher"
              THEN NULL ELSE "VehicleLiveLocation"."sharedRoute" END
            WHERE EXCLUDED."recordedAt" >= "VehicleLiveLocation"."recordedAt"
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
            ${latitude}, ${longitude},
            ${accuracy}, ${heading}, ${speed},
            ${recordedAt}, NOW()
          FROM live_write AS lw
          RETURNING "id"
        )
        SELECT lw."id"
        FROM live_write AS lw
        JOIN history_write AS hw ON TRUE
      `;

      if (updatedRows.length === 0) {
        return [];
      }

      // Process GPS distance using the same transaction and Ride lock.
      // ACCEPTED rides are not billed for vehicle movement.
      // IN_ROUTE rides contribute GPS distance to RideMeter.
      const meterResult = await processVehicleMeterGps(
        tx,
        rideId,
        {
          latitude,
          longitude,
          accuracyMeters: accuracy,
          recordedAt,
        },
        recordedAt
      );

      if (
        !meterResult.updated &&
        meterResult.reason === "METER_NOT_RUNNING"
      ) {
        console.warn(
          "[mobile/location/update] Active ride has no running meter:",
          rideId
        );
      }

      return updatedRows;
    },
    {
      maxWait: 5000,
      timeout: 15000,
    }
  );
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

    // Expo web is a browser, even with a mobile login. Only the authenticated
    // native client requests priority. This is coordination, not attestation.
    const nativeGps = body.nativeGps === true && req.headers.get("authorization")?.startsWith("Bearer ") === true;
    const publisher = typeof body.publisher === "string" ? body.publisher : "";
    if (source === LocationSource.VEHICLE && !/^[a-zA-Z0-9_-]{10,80}$/.test(publisher)) {
      return respond({ok:false, error:"Update HDRIVEN or reload the driver portal to share GPS."}, 400);
    }
    const recordedAt = new Date();
    if (source === LocationSource.VEHICLE && (typeof body.fixAt !== "number" ||
        !Number.isFinite(body.fixAt) || recordedAt.getTime()-body.fixAt > 20000 ||
        body.fixAt-recordedAt.getTime() > 10000 || accuracy == null || accuracy>100)) {
      return respond({ok:false,error:"Waiting for a fresh, accurate vehicle GPS reading."},400);
    }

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
              "recordedAt", "updatedAt", "nativeGps"
            )
            SELECT
              'loc_' || md5(random()::text || clock_timestamp()::text),
              er."id", ${latitude}, ${longitude}, ${accuracy},
              ${heading}, ${speed}, ${recordedAt}, NOW(), ${nativeGps}
            FROM eligible_ride AS er
            ON CONFLICT ("rideId") DO UPDATE SET
              "latitude" = EXCLUDED."latitude",
              "longitude" = EXCLUDED."longitude",
              "accuracyMeters" = EXCLUDED."accuracyMeters",
              "headingDegrees" = EXCLUDED."headingDegrees",
              "speedMetersSec" = EXCLUDED."speedMetersSec",
              "recordedAt" = EXCLUDED."recordedAt",
              "updatedAt" = NOW(),
              "nativeGps" = EXCLUDED."nativeGps"
            WHERE (EXCLUDED."nativeGps" OR NOT "RiderLiveLocation"."nativeGps" OR "RiderLiveLocation"."recordedAt" < NOW() - INTERVAL '30 seconds')
              AND EXCLUDED."recordedAt" >= "RiderLiveLocation"."recordedAt"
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
      : await updateVehicleLocationAndMeter({
          rideId: cleanRideId,
          latitude,
          longitude,
          accuracy,
          heading,
          speed,
          nativeGps, publisher, claim: body.claim === true,
          recordedAt,
        });

    if (updatedRows[0] && "standby" in updatedRows[0] && updatedRows[0].standby) {
      return NextResponse.json({ok:true, ignored:true, selectedBrowser:true}, {headers:corsHeaders});
    }
    if (updatedRows.length === 0) {
      const existing = source === LocationSource.RIDER
        ? await prisma.riderLiveLocation.findUnique({where:{rideId:cleanRideId},select:{recordedAt:true}})
        : await prisma.vehicleLiveLocation.findUnique({where:{rideId:cleanRideId},select:{recordedAt:true}});
      if (existing || source === LocationSource.VEHICLE) return NextResponse.json({ok:true, ignored:true, rideId:cleanRideId, source,
        recordedAt:existing?.recordedAt.toISOString()}, {headers:corsHeaders});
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
