import { hostedSandbox, usesShortWindow } from "./rideTimeout";
import type { Prisma } from "@prisma/client";
import { snapshotUsage } from "./rideUsageSnapshot";
import { feeFor, parseBands } from "./usageBands";

// Only the explicitly designated live project can access live schedules.
export function livePricing() {
  const e = process.env;
  return e.VERCEL === "1" && e.VERCEL_ENV === "production" &&
    !!e.VERCEL_PROJECT_ID && e.VERCEL_PROJECT_ID === e.HDRIVEN_LIVE_PROJECT_ID &&
    e.VERCEL_PROJECT_ID !== e.HDRIVEN_TEST_PROJECT_ID &&
    e.HDRIVEN_USAGE_SANDBOX !== "true" && !!e.STRIPE_SECRET_KEY?.startsWith("sk_live_");
}

function localPricing() {
  return !process.env.VERCEL && process.env.NODE_ENV !== "production" &&
    process.env.HDRIVEN_USAGE_SANDBOX === "true" &&
    !!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_");
}

// Keep existing card processing and timeout rules independent of live fees.
export function useSandboxPricing(at: Date) {
  return localPricing() || (hostedSandbox() && usesShortWindow(at));
}

export function pricingBlockers(at = new Date()): string[] {
  if (livePricing()) return process.env.HDRIVEN_LIVE_USAGE_PUBLISH === "true" ? [] :
    ["Live publishing is disabled. Existing live schedules still apply."];
  if (useSandboxPricing(at)) return [];
  if (process.env.VERCEL) return ["Publishing unavailable. Check the designated Vercel project, Stripe mode and hosted sandbox settings."];
  return ["Local publishing requires development mode, HDRIVEN_USAGE_SANDBOX=true and a Stripe test key."];
}

export function pricingEnabled() {
  return pricingBlockers().length === 0;
}

export async function priceAtCompletion(tx: Prisma.TransactionClient, at: Date, usageFareCents: number) {
  const live = livePricing();
  if (!live && !useSandboxPricing(at)) return snapshotUsage(usageFareCents);
  const query = {
    where: { effectiveAt: { lte: at }, removal: null }, orderBy: { effectiveAt: "desc" },
    select: { id: true, bands: true },
  } as const;
  const version = live ? await tx.liveUsageFeeVersion.findFirst(query) : await tx.usageFeeVersion.findFirst(query);
  if (!version) return snapshotUsage(usageFareCents);
  return {
    usagePolicy: "bands:" + version.id,
    usageFareCents,
    usageFeeCents: feeFor(parseBands(version.bands), usageFareCents),
  };
}
