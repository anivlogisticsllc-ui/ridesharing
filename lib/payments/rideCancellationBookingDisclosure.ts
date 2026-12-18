// Server-side policy and consent. No Stripe calls or database writes.
import { readRideCancellationFeeConfig } from "./rideCancellationFeePolicy";

// Sandbox collection is implemented. The existing opt-in flag AND test key
// remain mandatory; no production collection or driver compensation is enabled.
const UNIFIED_CANCELLATION_COLLECTION_READY = true;
export const CARD_CANCELLATION_POLICY_VERSION = "card-cancellation-v1";
export const UNIFIED_CANCELLATION_POLICY_VERSION = "ride-cancellation-v2";

export type BookingCancellationPolicy =
  | { enabled: false }
  | { enabled: true; feeCents: 300; version: string; paymentType: "ANY" };

export function buildBookingCancellationPolicy(
  env: Readonly<Record<string, string | undefined>>,
  collectionReady: boolean
): BookingCancellationPolicy {
  const config = readRideCancellationFeeConfig(env);
  return collectionReady && config.enabled && config.feeCents === 300
    ? { enabled: true, feeCents: 300, version: UNIFIED_CANCELLATION_POLICY_VERSION, paymentType: "ANY" }
    : { enabled: false };
}

export function getBookingCancellationPolicy(): BookingCancellationPolicy {
  return buildBookingCancellationPolicy(process.env, UNIFIED_CANCELLATION_COLLECTION_READY);
}

export type BookingCancellationDisclosure = {
  cancellationFeePolicyVersion: string | null;
  cancellationFeeDisclosedCents: number | null;
  cancellationFeePolicyAcceptedAt: Date | null;
};

export class BookingCancellationConsentError extends Error {
  constructor() {
    super("The cancellation policy has changed or has not been accepted. Refresh the booking form and review the policy before requesting a ride.");
    this.name = "BookingCancellationConsentError";
  }
}

export function validateBookingCancellationConsent(
  policy: BookingCancellationPolicy,
  paymentType: "CARD" | "CASH",
  consent: unknown,
  now: Date
): BookingCancellationDisclosure {
  if (!policy.enabled) {
    if (consent !== undefined && consent !== null) throw new BookingCancellationConsentError();
    return { cancellationFeePolicyVersion: null, cancellationFeeDisclosedCents: null,
      cancellationFeePolicyAcceptedAt: null };
  }
  if (!consent || typeof consent !== "object" || Array.isArray(consent)) {
    throw new BookingCancellationConsentError();
  }
  const supplied = consent as Record<string, unknown>;
  if (supplied.accepted !== true || supplied.version !== policy.version ||
      supplied.feeCents !== policy.feeCents || supplied.paymentType !== paymentType ||
      !Number.isFinite(now.getTime())) throw new BookingCancellationConsentError();
  return { cancellationFeePolicyVersion: policy.version,
    cancellationFeeDisclosedCents: policy.feeCents, cancellationFeePolicyAcceptedAt: now };
}
