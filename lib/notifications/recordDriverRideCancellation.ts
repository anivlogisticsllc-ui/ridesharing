// Server-only. Call inside the ride lifecycle transaction, while holding
// the Ride row lock, and only for a fresh cancellation before meter start.
import { BookingStatus, NotificationType, RideStatus, type Prisma } from "@prisma/client";

type LockedRide = {
  id: string;
  status: string;
  driverId: string | null;
  originCity: string | null;
  destinationCity: string | null;
};

export async function recordDriverRideCancellation(
  tx: Prisma.TransactionClient,
  ride: LockedRide,
  riderId: string
): Promise<void> {
  if (ride.status !== RideStatus.ACCEPTED || !ride.driverId) return;

  // Use a real accepted booking when available, including synthetic ride callers.
  const booking = await tx.booking.findFirst({
    where: { rideId: ride.id, riderId, status: BookingStatus.ACCEPTED },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true },
  });

  const route = [ride.originCity, ride.destinationCity].filter(Boolean).join(" → ");
  const message = route
    ? `The rider cancelled your accepted ride (${route}). You no longer need to proceed to the pickup location.`
    : "The rider cancelled your accepted ride. You no longer need to proceed to the pickup location.";

  // Both cancellation endpoints call this only on a fresh transition under
  // the same Ride lock. Concurrent/repeated requests cannot create duplicates.
  await tx.notification.create({
    data: {
      userId: ride.driverId,
      rideId: ride.id,
      bookingId: booking?.id ?? null,
      type: NotificationType.RIDE_CANCELLED_BY_RIDER,
      title: "Ride cancelled by rider",
      message,
      metadata: { cancelledBy: "RIDER", previousRideStatus: "ACCEPTED" },
    },
  });
}
