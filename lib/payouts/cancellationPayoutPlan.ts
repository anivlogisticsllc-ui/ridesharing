// Server-side weekly allocation planning. No Stripe writes or transfers.
import type { Prisma } from "@prisma/client";
import type { CancellationCompensationRow } from "./cancellationCompensation";

export function cancellationPayoutEnabled() {
  return process.env.RIDE_CANCELLATION_PAYOUT_ENABLED === "true" &&
    !!process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_");
}

export type AllocationEvidence = {
  feeId: string; netAmountCents: number; processorFeeCents: number;
  stripeChargeId: string; stripeBalanceTransactionId: string;
};

export async function lockDriverPayoutPlan(tx: Prisma.TransactionClient, driverId: string) {
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${driverId} AND "role" = 'DRIVER' FOR UPDATE`;
  if (locked.length !== 1) throw new Error("Driver not found.");
  // Coordinate the local snapshot with collection, reconciliation and exception updates.
  await tx.$queryRaw`SELECT "id" FROM "RideCancellationFee" WHERE "driverId" = ${driverId} ORDER BY "id" FOR UPDATE`;
}

export async function readCancellationPayoutPlan(db: Prisma.TransactionClient, driverId: string, rows: CancellationCompensationRow[]) {
  const allocations = await db.rideCancellationPayoutAllocation.findMany({
    where: { OR: [{ fee: { driverId } }, { payout: { driverId } }] },
    include: { fee: true, payout: true }, orderBy: { id: "asc" },
  });
  const byRide = new Map(rows.map(r => [r.rideId, r]));
  const reserved = new Set<string>();
  const allocatedPayoutIds = new Map<string, string>();
  let blockedReason: string | null = null;
  for (const a of allocations) {
    reserved.add(a.fee.rideId);
    const row = byRide.get(a.fee.rideId);
    const weekKey = a.payout.payoutWeekKey ?? "";
    const previousPayout = allocatedPayoutIds.get(weekKey);
    allocatedPayoutIds.set(weekKey, a.payoutId);
    const valid = (!previousPayout || previousPayout === a.payoutId) && a.fee.driverId === driverId && a.payout.driverId === driverId && !!a.payout.payoutWeekKey &&
      a.payout.currency.toUpperCase() === "USD" && a.payout.provider === "STRIPE" &&
      a.netAmountCents > 0 && a.netAmountCents + a.processorFeeCents === 300 &&
      row?.state === "CALCULATED" && row.netAmountCents === a.netAmountCents && row.processorFeeCents === a.processorFeeCents &&
      a.fee.stripeChargeId === a.stripeChargeId && a.fee.stripeBalanceTransactionId === a.stripeBalanceTransactionId &&
      (a.payout.status === "PAID" ? !!a.payout.providerRef : a.payout.status === "PENDING" && !a.payout.providerRef && !a.payout.executedAt);
    if (!valid) blockedReason = "Cancellation payout allocation requires reconciliation before further payouts.";
    if (row) {
      row.payoutWeekKey = a.payout.payoutWeekKey;
      row.payoutState = !valid ? "REVIEW_REQUIRED" : a.payout.status === "PAID" ? "PAID" : "RESERVED";
    }
  }
  const unallocated = rows.filter(r => !reserved.has(r.rideId) && r.state === "CALCULATED" && (r.netAmountCents ?? 0) > 0 && r.reconciledAt);
  for (const r of unallocated) r.payoutState = "UNALLOCATED";
  return { allocations, unallocated, blockedReason };
}

export async function reserveCancellationAllocations(tx: Prisma.TransactionClient, payoutId: string, driverId: string, rows: CancellationCompensationRow[]) {
  if (!rows.length) return;
  if (!cancellationPayoutEnabled()) throw new Error("Cancellation payout allocation is disabled.");
  const fees = await tx.rideCancellationFee.findMany({ where: { driverId, rideId: { in: rows.map(r => r.rideId) } } });
  if (fees.length !== rows.length) throw new Error("Cancellation fee identity changed.");
  const data = fees.map(f => {
    const row = rows.find(r => r.rideId === f.rideId);
    if (!row || row.state !== "CALCULATED" || row.netAmountCents == null || row.netAmountCents <= 0 ||
      f.status !== "CAPTURED_FEE_PENDING" || f.capturedAmountCents !== 300 || f.refundedAmountCents !== 0 ||
      f.processorFeeCents == null || row.processorFeeCents !== f.processorFeeCents || row.netAmountCents !== 300 - f.processorFeeCents ||
      !f.stripeChargeId || !f.stripeBalanceTransactionId || f.reviewReason) throw new Error("Cancellation compensation changed.");
    return { payoutId, feeId: f.id, netAmountCents: row.netAmountCents, processorFeeCents: f.processorFeeCents,
      stripeChargeId: f.stripeChargeId, stripeBalanceTransactionId: f.stripeBalanceTransactionId };
  });
  // No skipDuplicates: uniqueness violations roll back the entire payout record.
  await tx.rideCancellationPayoutAllocation.createMany({ data });
}
