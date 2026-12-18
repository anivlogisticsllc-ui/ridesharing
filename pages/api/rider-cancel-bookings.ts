// pages/api/rider-cancel-bookings.ts
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { BookingStatus, RideStatus } from "@prisma/client";
import { authOptions } from "./auth/[...nextauth]";
import { prisma } from "../../lib/prisma";

import { cancelRideAuthorization, type CancelRideAuthorizationResult } from "@/lib/payments/cancelRideAuthorization";
import { recordDriverRideCancellation } from "@/lib/notifications/recordDriverRideCancellation";
import { allowsRiderCancellation, type RiderCancellationQuote } from "@/lib/rides/riderCancellationQuote";
import { planRideCancellation, collectReservedCancellationFee } from "@/lib/payments/collectCardCancellationFee";
import { lockCancellationRider } from "@/lib/payments/outstandingCancellationFees";

type ApiResponse =
  | { ok: true; quote: RiderCancellationQuote }
  | { ok: true; bookingId: string; status: BookingStatus; paymentCancellation?: CancelRideAuthorizationResult["state"] | "FEE_CAPTURED" }
  | { ok: false; error: string };

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResponse>) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  const userId = (session?.user as { id?: string } | undefined)?.id;
  if (!userId) return res.status(401).json({ ok: false, error: "Not authenticated" });

  const { bookingId, quoteOnly, confirmation } = (req.body ?? {}) as {
    bookingId?: unknown; quoteOnly?: unknown; confirmation?: unknown;
  };
  if (quoteOnly !== undefined && typeof quoteOnly !== "boolean") {
    return res.status(400).json({ ok: false, error: "Invalid cancellation request." });
  }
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
      if (quoteOnly !== true) await lockCancellationRider(tx, userId);
      const rows = await tx.$queryRaw<Array<{ id: string; riderId: string | null; driverId: string | null; originCity: string | null; destinationCity: string | null; status: string; tripStartedAt: Date | null; tripCompletedAt: Date | null }>>`
        SELECT "id", "riderId", "driverId", "originCity", "destinationCity", "status"::text AS "status", "tripStartedAt", "tripCompletedAt"
        FROM "Ride" WHERE "id" = ${ownedBooking.rideId} FOR UPDATE
      `;
      const ride = rows[0];
      if (!ride) return { kind: "error" as const, status: 404, error: "Ride not found." };
      if (ride.riderId && ride.riderId !== userId) {
        return { kind: "error" as const, status: 403, error: "Ride rider identity does not match." };
      }
      if (ride.tripStartedAt || ride.tripCompletedAt || ride.status === RideStatus.IN_ROUTE || ride.status === RideStatus.COMPLETED) {
        return { kind: "error" as const, status: 409, error: "This ride can no longer be cancelled." };
      }

      const booking = await tx.booking.findFirst({
        where: { id: cleanBookingId, riderId: userId, rideId: ride.id },
        select: { id: true, status: true },
      });
      if (!booking) return { kind: "error" as const, status: 404, error: "Booking not found for this rider" };
      // A quote request is read-only, even for a closed or repeated request.
      const { quote, fee } = await planRideCancellation(tx, ride, userId, cleanBookingId);
      if (quoteOnly === true) {
        if (!quote || booking.status === BookingStatus.COMPLETED || booking.status === BookingStatus.CANCELLED) {
          return { kind: "error" as const, status: 409, error: "This ride can no longer be cancelled." };
        }
        return { kind: "quote" as const, quote };
      }
      if (booking.status === BookingStatus.COMPLETED) {
        return { kind: "error" as const, status: 409, error: "A completed booking cannot be cancelled." };
      }

      if (booking.status === BookingStatus.CANCELLED && ride.status !== RideStatus.CANCELLED) {
        return { kind: "ok" as const, newlyCancelled: false, feeReserved: false };
      }
      const newlyCancelled = ride.status !== RideStatus.CANCELLED;
      let feeReserved = false;
      if (newlyCancelled) {
        // Recompute from the current locked row before any cancellation writes.
        // A changed OPEN/ACCEPTED status or tampered quote requires fresh confirmation.
        if (!quote || !allowsRiderCancellation(quote, confirmation)) {
          return { kind: "error" as const, status: 409, error: "Ride or cancellation terms changed. Open Cancel again to review the current terms." };
        }
        // Persist the driver notification under the same ride lock, before changing status.
        await recordDriverRideCancellation(tx, ride, userId);
        const cancelledAt = new Date();
        if (fee) {
          await tx.rideCancellationFee.create({ data: { ...fee, cancelledAt } });
          feeReserved = true;
        }
        await tx.ride.update({ where: { id: ride.id }, data: { status: RideStatus.CANCELLED, cancelledAt } });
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
      return { kind: "ok" as const, newlyCancelled, feeReserved };
    });

    if (result.kind === "error") return res.status(result.status).json({ ok: false, error: result.error });
    if (result.kind === "quote") {
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ ok: true, quote: result.quote });
    }
    // The ride cancellation is committed. Stripe failure must not undo it.
    const paymentCancellation = result.newlyCancelled && result.feeReserved
      ? await collectReservedCancellationFee(ownedBooking.rideId)
      : result.newlyCancelled
      ? await cancelRideAuthorization({ rideId: ownedBooking.rideId, riderId: userId, actorUserId: userId })
      : null;
    if (paymentCancellation?.state === "REVIEW_REQUIRED") {
      console.warn("[rider-cancel-bookings] Payment cancellation requires review", {
        rideId: ownedBooking.rideId, reason: paymentCancellation.reason,
      });
    }
    return res.status(200).json({
      ok: true, bookingId: cleanBookingId, status: BookingStatus.CANCELLED,
      ...(paymentCancellation ? { paymentCancellation: paymentCancellation.state } : {}),
    });
  } catch (err) {
    console.error("Error cancelling booking:", err);
    return res.status(500).json({
      ok: false,
      error: err instanceof Error && process.env.NODE_ENV === "development" ? err.message : "Failed to cancel booking",
    });
  }
}
