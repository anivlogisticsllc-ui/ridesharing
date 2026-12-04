// app/api/driver/meter/route.ts
import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { getRideMeter } from "@/lib/meter/meterService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as { id?: unknown; role?: unknown } | undefined;
    if (typeof user?.id !== "string" || user.role !== "DRIVER") {
      return NextResponse.json({ ok: false, error: "Driver authentication required." }, { status: 401 });
    }
    const rideId = req.nextUrl.searchParams.get("rideId")?.trim();
    if (!rideId) {
      return NextResponse.json({ ok: false, error: "rideId is required." }, { status: 400 });
    }
    const ride = await prisma.ride.findFirst({
      where: { id: rideId, driverId: user.id },
      select: { id: true },
    });
    if (!ride) {
      return NextResponse.json({ ok: false, error: "Ride not found." }, { status: 404 });
    }
    const meter = await getRideMeter(rideId);
    if (!meter) {
      return NextResponse.json({ ok: false, error: "Ride meter not available." }, { status: 404 });
    }
    return NextResponse.json({ ok: true, meter }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[driver/meter] GET failed:", error);
    return NextResponse.json({ ok: false, error: "Failed to load ride meter." }, { status: 500 });
  }
}
