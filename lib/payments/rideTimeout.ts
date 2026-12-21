export const tipWindowMs = 5 * 60 * 1000;

export function hostedSandbox() {
  const env = process.env;
  return env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
    !!env.VERCEL_PROJECT_ID && env.VERCEL_PROJECT_ID === env.HDRIVEN_TEST_PROJECT_ID &&
    env.HDRIVEN_HOSTED_TIMEOUTS === "true" &&
    env.HDRIVEN_USAGE_SANDBOX === "true" && env.HDRIVEN_CARD_FEE_SANDBOX === "true" &&
    (env.HDRIVEN_QUEUE_SECRET?.length ?? 0) >= 32 && env.STRIPE_SECRET_KEY?.startsWith("sk_test_") === true;
}

// A fixed UTC cutoff survives restarts. Never infer one from the oldest open payment.
export function timeoutCutoff(): Date | null {
  const hosted = hostedSandbox();
  const value = hosted ? process.env.HDRIVEN_HOSTED_TEST_FROM : process.env.HDRIVEN_FINALIZE_TEST_FROM;
  if ((!hosted && (process.env.NODE_ENV === "production" || process.env.VERCEL)) ||
      !process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") ||
      !value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return null;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? at : null;
}

export function usesShortWindow(completed: Date) {
  const from = timeoutCutoff();
  return !!from && completed >= from;
}
