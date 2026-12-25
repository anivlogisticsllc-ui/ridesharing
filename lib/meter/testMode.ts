import type { Prisma } from "@prisma/client";

export const testMinute = 500;
export const windowMs = 60 * 60 * 1000;

export function settings(env: Record<string,string | undefined> = process.env) {
  const local = env.NODE_ENV === "development" && !env.VERCEL;
  const hosted = env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
    !!env.VERCEL_PROJECT_ID && env.VERCEL_PROJECT_ID === env.HDRIVEN_TEST_PROJECT_ID &&
    env.HDRIVEN_USAGE_SANDBOX === "true" && env.HDRIVEN_CARD_FEE_SANDBOX === "true";
  const scope = local ? "local" : hosted ? "hosted-" + env.VERCEL_PROJECT_ID : "";
  const ids = new Set((env.HDRIVEN_TEST_USER_IDS || "").split(",").map(x=>x.trim()).filter(Boolean));
  const allowed = !!scope && env.STRIPE_SECRET_KEY?.startsWith("sk_test_") === true && ids.size >= 2;
  return { scope, allowed, ids };
}

export function active(event: {expiresAt: Date|null} | null, now: Date) {
  return !!event?.expiresAt && event.expiresAt.getTime() > now.getTime();
}

export async function pricingEvent(tx: Prisma.TransactionClient, rider: string, driver: string,
  config = settings()) {
  if (!config.allowed || rider === driver || !config.ids.has(rider) || !config.ids.has(driver)) return null;
  const event = await tx.meterModeEvent.findFirst({
    where: {scope: config.scope}, orderBy: {id:"desc"}
  });
  return active(event, new Date()) ? event!.id : null;
}
