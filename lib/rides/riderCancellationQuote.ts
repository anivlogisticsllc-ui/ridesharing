// Shared, JSON-safe quote contract. The server creates the quote from the
// locked Ride row; the client only echoes it with the rider's confirmation.
// Fee-bearing terms are derived by the server-only cancellation planner.
export type RiderCancellationQuote = {
  rideId: string;
  bookingId: string;
  rideStatus: "OPEN" | "ACCEPTED";
  feeAmountCents: 0 | 300;
  policyVersion: string | null;
};

export type RiderCancellationConfirmation = RiderCancellationQuote & { accepted: true };

export function buildRiderCancellationQuote(
  ride: { id: string; status: string; tripStartedAt: Date | null; tripCompletedAt: Date | null },
  bookingId: string
): RiderCancellationQuote | null {
  if (!ride.id || !bookingId || ride.tripStartedAt || ride.tripCompletedAt ||
      (ride.status !== "OPEN" && ride.status !== "ACCEPTED")) return null;
  return { rideId: ride.id, bookingId, rideStatus: ride.status, feeAmountCents: 0, policyVersion: null };
}

export function isRiderCancellationQuote(value: unknown): value is RiderCancellationQuote {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const q = value as Record<string, unknown>;
  return typeof q.rideId === "string" && q.rideId.length > 0 &&
    typeof q.bookingId === "string" && q.bookingId.length > 0 &&
    (q.rideStatus === "OPEN" || q.rideStatus === "ACCEPTED") &&
    ((q.feeAmountCents === 0 && q.policyVersion === null) ||
      (q.feeAmountCents === 300 && (q.policyVersion === "card-cancellation-v1" || q.policyVersion === "ride-cancellation-v2") && q.rideStatus === "ACCEPTED"));
}

export function matchesRiderCancellationConfirmation(
  quote: RiderCancellationQuote, confirmation: unknown
): boolean {
  if (!isRiderCancellationQuote(confirmation)) return false;
  const c = confirmation as RiderCancellationConfirmation;
  return c.accepted === true && c.rideId === quote.rideId &&
    c.bookingId === quote.bookingId && c.rideStatus === quote.rideStatus &&
    c.feeAmountCents === quote.feeAmountCents && c.policyVersion === quote.policyVersion;
}

// Legacy clients may still cancel for free without a quote. They cannot
// authorize any fee. A positive quote always requires exact confirmation.
export function allowsRiderCancellation(
  quote: RiderCancellationQuote, confirmation: unknown
): boolean {
  return confirmation === undefined ? quote.feeAmountCents === 0 :
    matchesRiderCancellationConfirmation(quote, confirmation);
}
