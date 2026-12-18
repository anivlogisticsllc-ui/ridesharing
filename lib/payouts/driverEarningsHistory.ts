import { cancellationEarningsCents, type CancellationCompensationRow } from "./cancellationCompensation";

type RideEntry = { id: string; createdAt: string; ride?: { tripCompletedAt?: string | null; departureTime?: string | null } | null };
export function mergeDriverEarningsHistory<T extends RideEntry>(rides: readonly T[], cancellations: readonly CancellationCompensationRow[]) {
  const entries = [
    ...rides.map(ride => ({ kind: "ride" as const, ride, date: ride.ride?.tripCompletedAt || ride.ride?.departureTime || ride.createdAt })),
    ...cancellations.map(fee => ({ kind: "cancellation" as const, fee, date: fee.cancelledAt })),
  ];
  return entries.sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0));
}

// These amounts are display totals only, not new ride transactions or payout quotes.
export function cancellationHistoryTotals(rows: readonly CancellationCompensationRow[]) {
  const confirmed = rows.filter(r => r.state === "CALCULATED" && r.netAmountCents !== null &&
    Number.isSafeInteger(r.netAmountCents) && r.netAmountCents >= 0 && r.netAmountCents <= r.feeAmountCents &&
    r.processorFeeCents !== null && r.processorFeeCents >= 0 && r.netAmountCents + r.processorFeeCents === r.feeAmountCents);
  return { grossCents: confirmed.reduce((sum, r) => sum + r.feeAmountCents, 0),
    processingCents: confirmed.reduce((sum, r) => sum + (r.processorFeeCents ?? 0), 0),
    netCents: cancellationEarningsCents(confirmed) };
}
export function cancellationBankPayable(row: CancellationCompensationRow) {
  return row.state === "CALCULATED" && row.payoutState !== "REVIEW_REQUIRED" && (row.netAmountCents ?? 0) > 0;
}
export function cancellationPayoutLabel(row: Pick<CancellationCompensationRow, "state" | "payoutState">) {
  if (row.payoutState === "REVIEW_REQUIRED" || row.state === "REVIEW_REQUIRED") return "Requires review";
  if (row.payoutState === "PAID") return "Transfer recorded";
  if (row.payoutState === "RESERVED") return "Reserved for weekly payout";
  if (row.state === "WAIVED") return "No payout";
  if (row.state === "PROCESSOR_FEE_PENDING") return "Awaiting processing cost";
  if (row.state === "CALCULATED") return row.payoutState === "UNALLOCATED" ? "Not yet allocated" : "Status unavailable";
  return "Awaiting payment confirmation";
}
