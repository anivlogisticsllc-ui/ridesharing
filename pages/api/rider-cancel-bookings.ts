// pages/api/rider-cancel-bookings.ts
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { BookingStatus, RideStatus } from "@prisma/client";
import { authOptions } from "./auth/[...nextauth]";
import { prisma } from "../../lib/prisma";

type ApiResponse =
  | { ok: true; bookingId: string; status: BookingStatus }
  | { ok: false; error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResponse>) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) return res.status(401).json({ ok: false, error: "Not authenticated" });

  const { bookingId } = (req.body ?? {}) as { bookingId?: unknown };
  if (typeof bookingId !== "string" || !bookingId.trim()) {
    return res.status(400).json({ ok: false, error: "bookingId is required" });
  }
  const cleanBookingId = bookingId.trim();

  try {
    // Resolve ride id first, then lock the Ride row inside the transaction.
    // All lifecycle changes coordinate through that same row.
    const ownedBooking = await prisma.booking.findFirst({
      where: { id: cleanBookingId, riderId: userId },
      select: { rideId: true },
    });
    if (!ownedBooking) {
      return res.status(404).json({ ok: false, error: "Booking not found for this rider" });
    }

    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; status: string; tripStartedAt: Date | null }>>`
        SELECT "id", "status"::text AS "status", "tripStartedAt"
        FROM "Ride" WHERE "id" = ${ownedBooking.rideId} FOR UPDATE
      `;
      const ride = rows[0];
      if (!ride) return { kind: "error" as const, status: 404, error: "Ride not found." };
      if (ride.tripStartedAt || ride.status === RideStatus.IN_ROUTE || ride.status === RideStatus.COMPLETED) {
        return { kind: "error" as const, status: 409, error: "This ride can no longer be cancelled." };
      }

      const booking = await tx.booking.findFirst({
        where: { id: cleanBookingId, riderId: userId },
        select: { id: true, status: true },
      });
      if (!booking) return { kind: "error" as const, status: 404, error: "Booking not found for this rider" };
      if (booking.status === BookingStatus.COMPLETED) {
        return { kind: "error" as const, status: 409, error: "A completed booking cannot be cancelled." };
      }

      if (ride.status !== RideStatus.CANCELLED) {
        await tx.ride.update({ where: { id: ride.id }, data: { status: RideStatus.CANCELLED } });
      }
      await tx.booking.updateMany({
        where: { rideId: ride.id, riderId: userId, status: { notIn: [BookingStatus.CANCELLED, BookingStatus.COMPLETED] } },
        data: { status: BookingStatus.CANCELLED },
      });
      await tx.riderLiveLocation.deleteMany({
        where: { rideId: ride.id },
      });

      await tx.vehicleLiveLocation.deleteMany({
        where: { rideId: ride.id },
      });
      return { kind: "ok" as const };
    });

    if (result.kind === "error") return res.status(result.status).json({ ok: false, error: result.error });
    return res.status(200).json({ ok: true, bookingId: cleanBookingId, status: BookingStatus.CANCELLED });
  } catch (err) {
    console.error("Error cancelling booking:", err);
    return res.status(500).json({
      ok: false,
      error: err instanceof Error && process.env.NODE_ENV === "development" ? err.message : "Failed to cancel booking",
    });
  }
}
