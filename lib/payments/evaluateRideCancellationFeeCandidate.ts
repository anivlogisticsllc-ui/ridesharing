// Stage 9C-1: pure structural eligibility check. NOT authorization to charge.
// Future callers must use fresh server-derived values while holding the Ride
// lifecycle lock. Never call payment APIs based on this result alone.
import { readRideCancellationFeeConfig } from "./rideCancellationFeePolicy";

type BookingSnapshot = {
  id: string;
  rideId: string;
  riderId: string | null;
  status: string;
  paymentType: string | null;
  originalPaymentType: string | null;
  cancellationFeePolicyVersion: string | null;
  cancellationFeeDisclosedCents: number | null;
  cancellationFeePolicyAcceptedAt: Date | null;
};

export type CancellationCandidateInput = {
  env: Readonly<Record<string, string | undefined>>;
  actorUserId: string;
  riderId: string;
  now: Date;
  // A server-controlled policy version, not a value supplied by the client.
  expectedPolicyVersion: string;
  // Snapshot the actual existing record under the same ride lock.
  existingFeeRecord: boolean;
  ride: {
    id: string;
    riderId: string | null;
    driverId: string | null;
    status: string;
    tripStartedAt: Date | null;
    tripCompletedAt: Date | null;
  };
  // All bookings for this ride, not just a client-selected booking.
  bookings: readonly BookingSnapshot[];
};

export type CancellationCandidateResult =
  | { state: "NO_FEE"; reason: "DISABLED" | "OPEN_RIDE" }
  | { state: "REVIEW_REQUIRED"; reason: string }
  | { state: "CANDIDATE"; rideId: string; bookingId: string; riderId: string;
      driverId: string; previousRideStatus: "ACCEPTED";
      originalPaymentType: "CARD" | "CASH"; feeAmountCents: number;
      policyVersion: string; policyAcceptedAt: string; cancelledAt: string };

const review = (reason: string): CancellationCandidateResult =>
  ({ state: "REVIEW_REQUIRED", reason });

export function evaluateRideCancellationFeeCandidate(
  input: CancellationCandidateInput
): CancellationCandidateResult {
  const config = readRideCancellationFeeConfig(input.env);
  const { ride, riderId, actorUserId, bookings, now, expectedPolicyVersion } = input;
  if (!ride.id || !riderId || actorUserId !== riderId ||
      (ride.riderId !== null && ride.riderId !== riderId)) {
    return review("RIDER_IDENTITY_MISMATCH");
  }
  if (input.existingFeeRecord) return review("EXISTING_FEE_RECORD");
  if (ride.tripStartedAt || ride.tripCompletedAt ||
      (ride.status !== "OPEN" && ride.status !== "ACCEPTED")) {
    return review("NOT_A_FRESH_PRE_METER_CANCELLATION");
  }
  if (!config.enabled || config.feeCents === null) {
    return { state: "NO_FEE", reason: "DISABLED" };
  }
  if (ride.status === "OPEN") {
    return ride.driverId
      ? review("OPEN_RIDE_HAS_ASSIGNED_DRIVER")
      : { state: "NO_FEE", reason: "OPEN_RIDE" };
  }
  if (!ride.driverId || ride.driverId === riderId) return review("INVALID_ASSIGNED_DRIVER");
  // Initial single-booking scope. Ambiguous/multi-booking cases are not chargeable
  // automatically, including synthetic ride requests without a real booking.
  if (bookings.length !== 1) return review("AMBIGUOUS_BOOKING");
  const booking = bookings[0];
  if (!booking.id || booking.rideId !== ride.id || booking.riderId !== riderId ||
      booking.status !== "ACCEPTED") return review("BOOKING_IDENTITY_OR_STATUS_MISMATCH");
  if (booking.paymentType !== "CARD" && booking.paymentType !== "CASH") {
    return review("UNKNOWN_PAYMENT_TYPE");
  }
  if (booking.originalPaymentType !== null && booking.originalPaymentType !== booking.paymentType) {
    return review("PAYMENT_TYPE_CHANGED");
  }
  if (!expectedPolicyVersion.trim() || booking.cancellationFeePolicyVersion !== expectedPolicyVersion ||
      booking.cancellationFeeDisclosedCents !== config.feeCents) {
    return review("DISCLOSED_POLICY_OR_AMOUNT_MISMATCH");
  }
  const accepted = booking.cancellationFeePolicyAcceptedAt;
  if (!(now instanceof Date) || !Number.isFinite(now.getTime()) ||
      !(accepted instanceof Date) || !Number.isFinite(accepted.getTime()) ||
      accepted.getTime() > now.getTime()) return review("POLICY_ACCEPTANCE_NOT_VERIFIED");
  // CANDIDATE means structural evidence only. Grace periods, waivers, explicit
  // cancellation confirmation, financial evidence, payment ownership and payout
  // rules still require separate checks before any payment operation is allowed.
  return {
    state: "CANDIDATE", rideId: ride.id, bookingId: booking.id, riderId,
    driverId: ride.driverId, previousRideStatus: "ACCEPTED",
    originalPaymentType: booking.paymentType, feeAmountCents: config.feeCents,
    policyVersion: expectedPolicyVersion, policyAcceptedAt: accepted.toISOString(),
    cancelledAt: now.toISOString(),
  };
}
