// pages/api/driver/available-rides.ts
import type { NextApiRequest, NextApiResponse } from "next";
import { BookingStatus, RideStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getDriverRouteUser } from "@/lib/mobile/driverRouteAuth";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Access-Control-Allow-Origin", "http://localhost:8081");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Methods", "GET,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Vary", "Origin");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  try {
    const user = await getDriverRouteUser(req, res);
    if (!user) return res.status(401).json({ ok: false, error: "Not authenticated" });
    if (user.role !== UserRole.DRIVER) {
      return res.status(403).json({ ok: false, error: "Only drivers can view available requests." });
    }
    // Same OPEN/unassigned criteria as the web list. Only requests with
    // a pending booking can be accepted by the existing booking endpoint.
    const rides = await prisma.ride.findMany({
      where: {
        status: RideStatus.OPEN,
        driverId: null,
        bookings: { some: { status: BookingStatus.PENDING } },
      },
      orderBy: [{ departureTime: "asc" }, { id: "asc" }],
      select: {
        id: true,
        originCity: true,
        destinationCity: true,
        departureTime: true,
        distanceMiles: true,
        totalPriceCents: true,
        passengerCount: true,
        bookings: {
          where: { status: BookingStatus.PENDING },
          orderBy: { createdAt: "asc" },
          take: 1,
          select: { id: true, paymentType: true, cashDiscountBps: true },
        },
      },
    });
    return res.status(200).json({
      ok: true,
      rides: rides.map((ride) => {
        const booking = ride.bookings[0];
        const base = ride.totalPriceCents ?? 0;
        const bps = Math.max(0, Math.min(5000, booking?.cashDiscountBps ?? 0));
        return {
          rideId: ride.id,
          originCity: ride.originCity,
          destinationCity: ride.destinationCity,
          departureTime: ride.departureTime.toISOString(),
          distanceMiles: ride.distanceMiles,
          passengerCount: ride.passengerCount,
          paymentType: booking?.paymentType ?? null,
          cashDiscountBps: bps,
          estimatedFareCents: booking?.paymentType === "CASH"
            ? Math.max(0, Math.round(base * (1 - bps / 10000)))
            : base,
        };
      }),
    });
  } catch (error) {
    console.error("[driver/available-rides] error:", error);
    return res.status(500).json({ ok: false, error: "Unable to load available ride requests." });
  }
}
