import { hostedSandbox, usesShortWindow } from "./rideTimeout";
import type { Prisma } from "@prisma/client";
import { snapshotUsage } from "./rideUsageSnapshot";
import { feeFor, parseBands } from "./usageBands";

export function pricingBlockers(): string[] {
  const reasons: string[] = [];
  if (process.env.HDRIVEN_USAGE_SANDBOX !== "true")
    reasons.push("HDRIVEN_USAGE_SANDBOX is off. Restart npm run dev from the terminal where you set the flag.");
  if (process.env.NODE_ENV === "production")
    reasons.push("Publishing requires the development server.");
  if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_"))
    reasons.push("The server does not have a Stripe sandbox secret key. Check the local test configuration.");
  return reasons;
}

export function pricingEnabled() {
  return pricingBlockers().length === 0;
}

// Hosted test rides may read scheduled bands. Publishing remains development-only.
export function useSandboxPricing(at: Date) {
  return pricingEnabled() || (hostedSandbox() && usesShortWindow(at));
}

export async function priceAtCompletion(tx: Prisma.TransactionClient, at: Date, usageFareCents: number) {
  if (!useSandboxPricing(at)) return snapshotUsage(usageFareCents);
  const version = await tx.usageFeeVersion.findFirst({
    where: { effectiveAt: { lte: at }, removal: null }, orderBy: { effectiveAt: "desc" },
    select: { id: true, bands: true },
  });
  if (!version) return snapshotUsage(usageFareCents);
  return {
    usagePolicy: "bands:" + version.id,
    usageFareCents,
    usageFeeCents: feeFor(parseBands(version.bands), usageFareCents),
  };
}
