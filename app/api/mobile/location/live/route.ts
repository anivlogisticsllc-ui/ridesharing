import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import { BookingStatus, LocationSource, RideStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const MAX_LOCATION_AGE_MS = 30_000;
const LAST_KNOWN_AGE_MS = 120_000;
const corsHeaders = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};
type AuthenticatedUser = { userId: string; role: UserRole };
type LivePosition = {
  source: LocationSource;
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  headingDegrees: number | null;
  speedMetersSec: number | null;
  recordedAt: string;
};
type ApiResponse =
  | { ok: true; rideId: string; rideStatus: RideStatus; trackingActive: boolean;
      nativeGps?: boolean; route?: unknown; locations: LivePosition[]; lastKnownLocations: LivePosition[] }
  | { ok: false; error: string };
function respond(body: ApiResponse, status = 200) {
  return NextResponse.json(body, { status, headers: corsHeaders });
}
function asRole(value: unknown): UserRole | null {
  if (value === UserRole.RIDER) return UserRole.RIDER;
  if (value === UserRole.DRIVER) return UserRole.DRIVER;
  return null;
}
async function authenticate(req: NextRequest): Promise<AuthenticatedUser | null> {
  const authorization = req.headers.get("authorization");
  if (authorization !== null) {
    if (!authorization.startsWith("Bearer ")) return null;
    const token = authorization.slice(7).trim();
    const secret = process.env.MOBILE_JWT_SECRET;
    if (!token || !secret) return null;
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
      const role = asRole(payload.role);
      return typeof payload.sub === "string" && payload.sub && role
        ? { userId: payload.sub, role } : null;
    } catch { return null; }
  }
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: unknown; role?: unknown } | undefined;
  const role = asRole(user?.role);
  return typeof user?.id === "string" && user.id && role ? { userId: user.id, role } : null;
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}
export async function GET(req: NextRequest) {
  try {
    const rideId = req.nextUrl.searchParams.get("rideId")?.trim() ?? "";
    if (!rideId) return respond({ ok: false, error: "rideId is required." }, 400);
    const user = await authenticate(req);
    if (!user) return respond({ ok: false, error: "Not authenticated." }, 401);
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      select: {
        id: true, status: true, riderId: true, driverId: true,
        bookings: { where: { riderId: user.userId, status: BookingStatus.ACCEPTED }, select: { id: true }, take: 1 },
      },
    });
    if (!ride) return respond({ ok: false, error: "Ride not found." }, 404);
    const isDriver = user.role === UserRole.DRIVER && ride.driverId === user.userId;
    const isRider = user.role === UserRole.RIDER && (ride.riderId === user.userId || ride.bookings.length > 0);
    if (!isDriver && !isRider) return respond({ ok: false, error: "You are not assigned to this ride." }, 403);
    const trackingActive = ride.status === RideStatus.ACCEPTED || ride.status === RideStatus.IN_ROUTE;
    if (!trackingActive) return respond({ ok: true, rideId, rideStatus: ride.status, trackingActive: false, locations: [], lastKnownLocations: [] });
    const riderSource = ride.status === RideStatus.ACCEPTED && isDriver;
    const location = riderSource
      ? await prisma.riderLiveLocation.findUnique({ where: { rideId } })
      : await prisma.vehicleLiveLocation.findUnique({ where: { rideId } });
    const locations: LivePosition[] = [];
    const lastKnownLocations: LivePosition[] = [];
    if (location && Number.isFinite(location.latitude) && Number.isFinite(location.longitude)) {
      const point: LivePosition = {
        source: riderSource ? LocationSource.RIDER : LocationSource.VEHICLE,
        latitude: location.latitude, longitude: location.longitude,
        accuracyMeters: location.accuracyMeters,
        headingDegrees: location.headingDegrees,
        speedMetersSec: location.speedMetersSec,
        recordedAt: location.recordedAt.toISOString(),
      };
      const age = Math.max(0, Date.now() - location.recordedAt.getTime());
      if (age <= MAX_LOCATION_AGE_MS) locations.push(point);
      // Compatibility: stale coordinates never enter the existing live array.
      else if (age <= LAST_KNOWN_AGE_MS) lastKnownLocations.push(point);
    }
    // Share only with the assigned parties during the metered trip.
    const saved = (isDriver || isRider) && ride.status === RideStatus.IN_ROUTE && location && "sharedRoute" in location
      ? location.sharedRoute as { nativeGps?:boolean; revision?: string; expires?: number } | null : null;
    const route = saved && !!saved.nativeGps === !!location?.nativeGps && saved.expires && saved.expires > Date.now()
      ? (saved.revision === req.nextUrl.searchParams.get("revision") ? undefined : saved) : null;
    return respond({ ok: true, rideId, rideStatus: ride.status, trackingActive: true, locations, lastKnownLocations, route, nativeGps: location?.nativeGps === true && Date.now()-location.recordedAt.getTime()<25000 });
  } catch (error) {
    console.error("[mobile/location/live] error:", error);
    return respond({ ok: false, error: "Failed to retrieve live locations." }, 500);
  }
}

// Independent of GPS updates. This endpoint never advances recordedAt or the meter.
export async function POST(req: NextRequest) {
  const fail = (status: number) => respond({ ok:false, error:"Cannot share this route." }, status);
  try {
    if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return fail(415);
    const user = await authenticate(req);
    if (!user || user.role !== UserRole.DRIVER) return fail(403);
    if (Number(req.headers.get("content-length")) > 100000) return fail(413);
    const raw = await req.text();
    if (raw.length > 100000) return fail(413);
    const body = JSON.parse(raw) as Record<string,unknown>;
    if (!body || typeof body !== "object") return fail(400);
    const { rideId, points, distance, duration, updated, selectedAt } = body;
    const now = Date.now();
    if (typeof rideId !== "string" || !rideId || rideId.length > 128 ||
        typeof updated !== "number" || !Number.isSafeInteger(updated) || now-updated > 180000 || updated > now+30000 ||
        typeof selectedAt !== "number" || !Number.isSafeInteger(selectedAt) || selectedAt < updated || selectedAt > now+30000 ||
        typeof distance !== "number" || !(distance >= 0 && distance <= 10000000) ||
        typeof duration !== "number" || !(duration >= 0 && duration <= 604800) ||
        !Array.isArray(points) || points.length < 2 || points.length > 2000 ||
        !points.every(p => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) &&
          Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90)) return fail(400);
    const nativeGps = body.nativeGps === true && req.headers.get("authorization")?.startsWith("Bearer ") === true;
    if (typeof body.publisher !== "string" || !/^[a-zA-Z0-9_-]{10,80}$/.test(body.publisher)) return fail(400);
    const revision = crypto.randomUUID();
    const expires = Math.min(now,updated) + 180000;
    const payload = JSON.stringify({ nativeGps, points, distance, duration, updated, selectedAt, revision, expires });
    // Reject late selections and writes from another driver. Never create a location from a route.
    const count = await prisma.$executeRaw`
      UPDATE "VehicleLiveLocation" AS v SET "sharedRoute" = ${payload}::jsonb
      FROM "Ride" AS r WHERE v."rideId" = r."id" AND r."id" = ${rideId}
        AND r."driverId" = ${user.userId} AND r."status" = 'IN_ROUTE'
        AND v."gpsPublisher" = ${body.publisher}
        AND v."nativeGps" = ${nativeGps}
        AND (v."sharedRoute" IS NULL OR v."sharedRoute"->>'nativeGps' IS DISTINCT FROM ${String(nativeGps)} OR (v."sharedRoute"->>'selectedAt')::bigint <= ${selectedAt}::bigint)
    `;
    if (!count) return fail(409);
    return NextResponse.json({ ok:true }, { headers:corsHeaders });
  } catch (error) {
    return fail(error instanceof SyntaxError ? 400 : 500);
  }
}
