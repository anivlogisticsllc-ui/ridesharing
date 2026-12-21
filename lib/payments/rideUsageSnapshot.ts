// Keep this legacy policy stable for pre-snapshot rides and refund adjustments.
export const usagePolicy = "fare-10pct-v1";

export function legacyUsageFee(fareCents: number) {
  return Math.round(fareCents * 0.1);
}

export function snapshotUsage(usageFareCents: number) {
  return { usagePolicy, usageFareCents, usageFeeCents: legacyUsageFee(usageFareCents) };
}
