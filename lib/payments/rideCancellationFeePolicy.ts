// Stage 9B foundation only. No payment calls or database writes.
// Later callers must also validate disclosure, eligibility and live Stripe state.
export const DEFAULT_RIDE_CANCELLATION_FEE_CENTS = 300;

export function readRideCancellationFeeConfig(
  env: Readonly<Record<string, string | undefined>>
): { enabled: boolean; feeCents: number | null } {
  const raw = env.RIDE_CANCELLATION_FEE_CENTS ?? String(DEFAULT_RIDE_CANCELLATION_FEE_CENTS);
  const amount = /^[1-9][0-9]*$/.test(raw) ? Number(raw) : NaN;
  // Require a valid positive Prisma Int amount and a sandbox secret key.
  const feeCents = Number.isSafeInteger(amount) && amount <= 2147483647
    ? amount
    : null;
  return {
    enabled:
      env.RIDE_CANCELLATION_FEE_ENABLED === "true" &&
      Boolean(env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) &&
      feeCents !== null,
    feeCents,
  };
}
