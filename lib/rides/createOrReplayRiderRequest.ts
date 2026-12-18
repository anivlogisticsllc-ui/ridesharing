// Server-only: a clientRequestId identifies one immutable ride request.
// Use inside the caller's transaction so a new ride and its booking commit together.
import { BookingStatus, PaymentType, RideStatus, type Prisma } from "@prisma/client";
import { lockCancellationRider, readOutstandingCancellationFees, OUTSTANDING_CANCELLATION_MESSAGE } from "@/lib/payments/outstandingCancellationFees";
import type { BookingCancellationDisclosure } from "@/lib/payments/rideCancellationBookingDisclosure";

export class RiderRequestConflict extends Error {
  constructor(message = "This ride request ID is already in use. Refresh your rides and use a new request for a new ride.") {
    super(message);
    this.name = "RiderRequestConflict";
  }
}

type RequestData = {
  clientRequestId: string;
  riderId: string;
  originCity: string;
  originLat: number;
  originLng: number;
  destinationCity: string;
  destinationLat: number;
  destinationLng: number;
  departureTime: Date;
  passengerCount: number;
  distanceMiles: number;
  totalPriceCents: number;
};

type BookingData = {
  paymentType: PaymentType;
  cashDiscountBps: number;
  baseAmountCents: number;
  discountCents: number;
  finalAmountCents: number;
};

export async function createOrReplayRiderRequest(
  tx: Prisma.TransactionClient,
  request: RequestData,
  pricing: BookingData,
  disclosure: BookingCancellationDisclosure
) {
  // Serialize new requests against fee reservation for the same rider.
  await lockCancellationRider(tx, request.riderId);
  if ((await readOutstandingCancellationFees(tx, request.riderId)).blocked) {
    throw new RiderRequestConflict(OUTSTANDING_CANCELLATION_MESSAGE);
  }
  // PostgreSQL INSERT ... ON CONFLICT DO NOTHING. Unlike upsert's update
  // branch, a duplicate request cannot alter ownership or lifecycle state.
  const inserted = await tx.ride.createMany({
    data: [{ ...request, status: RideStatus.OPEN }],
    skipDuplicates: true,
  });
  const ride = await tx.ride.findUnique({
    where: { clientRequestId: request.clientRequestId },
  });
  if (!ride || ride.riderId !== request.riderId) throw new RiderRequestConflict();

  if (inserted.count === 1) {
    const booking = await tx.booking.create({
      data: {
        rideId: ride.id,
        riderId: request.riderId,
        status: BookingStatus.PENDING,
        ...pricing,
        ...disclosure,
        originalPaymentType: pricing.paymentType,
        originalCashDiscountBps: pricing.cashDiscountBps,
        paymentMethodId: null,
        currency: "usd",
      },
    });
    return { ride, booking };
  }

  // Replays are read-only and must describe the same unassigned OPEN ride.
  // Never reconstruct a missing booking or rewrite a previously agreed price.
  if (ride.status !== RideStatus.OPEN || ride.driverId !== null ||
      ride.tripStartedAt || ride.tripCompletedAt ||
      ride.originCity !== request.originCity || ride.originLat !== request.originLat ||
      ride.originLng !== request.originLng || ride.destinationCity !== request.destinationCity ||
      ride.destinationLat !== request.destinationLat || ride.destinationLng !== request.destinationLng ||
      ride.departureTime.getTime() !== request.departureTime.getTime() ||
      ride.passengerCount !== request.passengerCount || ride.distanceMiles !== request.distanceMiles ||
      ride.totalPriceCents !== request.totalPriceCents) {
    throw new RiderRequestConflict();
  }
  const bookings = await tx.booking.findMany({
    where: { rideId: ride.id },
    take: 2,
  });
  const booking = bookings[0];
  if (bookings.length !== 1 || !booking || booking.riderId !== request.riderId ||
      booking.status !== BookingStatus.PENDING || booking.paymentType !== pricing.paymentType ||
      (booking.originalPaymentType !== null && booking.originalPaymentType !== pricing.paymentType) ||
      booking.cashDiscountBps !== pricing.cashDiscountBps ||
      booking.baseAmountCents !== pricing.baseAmountCents ||
      booking.discountCents !== pricing.discountCents ||
      booking.finalAmountCents !== pricing.finalAmountCents ||
      booking.cancellationFeePolicyVersion !== disclosure.cancellationFeePolicyVersion ||
      booking.cancellationFeeDisclosedCents !== disclosure.cancellationFeeDisclosedCents ||
      Boolean(booking.cancellationFeePolicyAcceptedAt) !== Boolean(disclosure.cancellationFeePolicyAcceptedAt) ||
      booking.stripePaymentIntentId !== null) {
    throw new RiderRequestConflict();
  }
  return { ride, booking };
}
