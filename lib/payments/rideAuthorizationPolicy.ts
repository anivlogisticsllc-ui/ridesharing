
 // lib/payments/rideAuthorizationPolicy.ts

export const RIDE_AUTHORIZATION_BUFFER_BPS = 5000;

export const RIDE_AUTHORIZATION_MODEL = "1.5x_estimate";

export function computeRideAuthorizedCents(
  estimatedFareCents: number
): number {
  if (
    !Number.isSafeInteger(estimatedFareCents) ||
    estimatedFareCents <= 0
  ) {
    throw new Error("Invalid estimated ride fare.");
  }

  const bufferCents = Math.round(
    (estimatedFareCents * RIDE_AUTHORIZATION_BUFFER_BPS) / 10000
  );

  const authorizedCents = estimatedFareCents + bufferCents;

  if (!Number.isSafeInteger(authorizedCents)) {
    throw new Error("Invalid ride authorization amount.");
  }

  return authorizedCents;
}
