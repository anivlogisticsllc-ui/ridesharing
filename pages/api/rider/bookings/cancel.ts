// pages/api/rider/bookings/cancel.ts
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { BookingStatus, RideStatus } from "@prisma/client";
import { authOptions } from "../../auth/[...nextauth]";
import { prisma } from "../../../../lib/prisma";

import { cancelRideAuthorization, type CancelRideAuthorizationResult } from "@/lib/payments/cancelRideAuthorization";
import { recordDriverRideCancellation } from "@/lib/notifications/recordDriverRideCancellation";
import { allowsRiderCancellation, type RiderCancellationQuote } from "@/lib/rides/riderCancellationQuote";
import { planRideCancellation, collectReservedCancellationFee } from "@/lib/payments/collectCardCancellationFee";
import { lockCancellationRider } from "@/lib/payments/outstandingCancellationFees";

type ApiResponse =
  | { ok: true; quote: RiderCancellationQuote }
  | { ok: true; bookingId: string; status: BookingStatus; paymentCancellation?: CancelRideAuthorizationResult["state"] | "FEE_CAPTURED" }
  | { ok: false; error: string };

type CancellationResult =
  | { kind: "quote"; quote: RiderCancellationQuote }
  | { kind: "ok"; bookingId: string; status: BookingStatus; newlyCancelled?: boolean; feeReserved?: boolean }
  | { kind: "error"; status: number; message: string };

function getUserId(session: unknown): string | null {
  const id = (session as { user?: { id?: unknown } } | null)?.user?.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResponse>) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  const userId = getUserId(session);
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
  const synthetic = cleanBookingId.startsWith("ride-");
  const syntheticRideId = synthetic ? cleanBookingId.slice(5) : null;
  if (synthetic && !syntheticRideId) {
    return res.status(400).json({ ok: false, error: "Invalid ride ID." });
  }

  try {
    // Resolve the ride ID without mutating data; verify ownership again under lock.
    const initialBooking = synthetic
      ? null
      : await prisma.booking.findUnique({
          where: { id: cleanBookingId },
          select: { rideId: true },
        });
    if (!synthetic && !initialBooking) {
      return res.status(404).json({ ok: false, error: "Booking not found." });
    }
    const rideId = syntheticRideId ?? initialBooking!.rideId;

    const result: CancellationResult = await prisma.$transaction(async (tx) => {
      if (quoteOnly !== true) await lockCancellationRider(tx, userId);
      const rows = await tx.$queryRaw<Array<{
        id: string;
        riderId: string | null;
        driverId: string | null;
        originCity: string | null;
        destinationCity: string | null;
        status: string;
        tripStartedAt: Date | null;
        tripCompletedAt: Date | null;
      }>>`
        SELECT "id", "riderId", "driverId", "originCity", "destinationCity", "status"::text AS "status", "tripStartedAt", "tripCompletedAt"
        FROM "Ride" WHERE "id" = ${rideId} FOR UPDATE
      `;
      const ride = rows[0];
      if (!ride) return { kind: "error", status: 404, message: "Ride not found." };

      const booking = synthetic
        ? null
        : await tx.booking.findUnique({
            where: { id: cleanBookingId },
            select: { id: true, rideId: true, riderId: true, status: true },
          });

      if (!synthetic && (!booking || booking.rideId !== ride.id)) {
        return { kind: "error", status: 404, message: "Booking not found." };
      }
      const owns = synthetic
        ? ride.riderId === userId
        : booking?.riderId === userId && (!ride.riderId || ride.riderId === userId);
      if (!owns) {
        return { kind: "error", status: 403, message: "You are not allowed to cancel this booking." };
      }

      if (ride.tripStartedAt || ride.tripCompletedAt || ride.status === RideStatus.IN_ROUTE || ride.status === RideStatus.COMPLETED) {
        return { kind: "error", status: 400, message: "This ride can no longer be cancelled." };
      }
      // A quote request is read-only, even for a closed or repeated request.
      const { quote, fee } = await planRideCancellation(tx, ride, userId, cleanBookingId);
      if (quoteOnly === true) {
        if (!quote || booking?.status === BookingStatus.COMPLETED || booking?.status === BookingStatus.CANCELLED) {
          return { kind: "error", status: 409, message: "This ride can no longer be cancelled." };
        }
        return { kind: "quote", quote };
      }
      if (booking?.status === BookingStatus.COMPLETED) {
        return { kind: "ok", bookingId: booking.id, status: BookingStatus.COMPLETED };
      }
      if (booking?.status === BookingStatus.CANCELLED && ride.status !== RideStatus.CANCELLED) {
        // Keep the previous idempotent behavior; do not cancel an unrelated ride.
        return { kind: "ok", bookingId: booking.id, status: BookingStatus.CANCELLED };
      }

      const newlyCancelled = ride.status !== RideStatus.CANCELLED;
      let feeReserved = false;
      if (newlyCancelled) {
        // Recompute from the current locked row before any cancellation writes.
        // A changed OPEN/ACCEPTED status or tampered quote requires fresh confirmation.
        if (!quote || !allowsRiderCancellation(quote, confirmation)) {
          return { kind: "error", status: 409, message: "Ride or cancellation terms changed. Open Cancel again to review the current terms." };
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
        where: {
          rideId: ride.id,
          riderId: userId,
          status: { notIn: [BookingStatus.CANCELLED, BookingStatus.COMPLETED] },
        },
        data: { status: BookingStatus.CANCELLED },
      });
      await tx.riderLiveLocation.deleteMany({
        where: { rideId: ride.id },
      });

      await tx.vehicleLiveLocation.deleteMany({
        where: { rideId: ride.id },
      });
      return {
        kind: "ok",
        bookingId: synthetic ? cleanBookingId : booking!.id,
        status: BookingStatus.CANCELLED,
        newlyCancelled, feeReserved,
      };
    });

    if (result.kind === "error") {
      return res.status(result.status).json({ ok: false, error: result.message });
    }
    if (result.kind === "quote") {
      res.setHeader("Cache-Control", "no-store");
      return res.status(200).json({ ok: true, quote: result.quote });
    }
    // Only a fresh cancellation may initiate a Stripe cancellation.
    // A repeated request for an older cancelled ride does not change its payment.
    const paymentCancellation = result.newlyCancelled && result.feeReserved
      ? await collectReservedCancellationFee(rideId)
      : result.newlyCancelled && result.status === BookingStatus.CANCELLED
      ? await cancelRideAuthorization({ rideId, riderId: userId, actorUserId: userId })
      : null;
    if (paymentCancellation?.state === "REVIEW_REQUIRED") {
      console.warn("[rider/bookings/cancel] Payment cancellation requires review", {
        rideId, reason: paymentCancellation.reason,
      });
    }
    return res.status(200).json({
      ok: true, bookingId: result.bookingId, status: result.status,
      ...(paymentCancellation ? { paymentCancellation: paymentCancellation.state } : {}),
    });
  } catch (err) {
    console.error("Error cancelling booking or ride:", err);
    return res.status(500).json({
      ok: false,
      error: err instanceof Error && process.env.NODE_ENV === "development" ? err.message : "Failed to cancel booking",
    });
  }
}
