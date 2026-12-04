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
  "Access-Control-Allow-Methods": "GET,OPTIONS",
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
      locations: LivePosition[]; lastKnownLocations: LivePosition[] }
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
    return respond({ ok: true, rideId, rideStatus: ride.status, trackingActive: true, locations, lastKnownLocations });
  } catch (error) {
    console.error("[mobile/location/live] error:", error);
    return respond({ ok: false, error: "Failed to retrieve live locations." }, 500);
  }
}
