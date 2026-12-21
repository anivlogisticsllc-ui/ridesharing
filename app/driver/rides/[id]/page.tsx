// app/driver/rides/[id]/page.tsx

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import DriverRideAutoRefresh from "@/components/driver/DriverRideAutoRefresh";
import { prisma } from "@/lib/prisma";
import { buildDriverPayoutView } from "@/lib/payouts/buildDriverPayoutView";
import {
  BookingStatus,
  DisputeStatus,
  PaymentType,
  RidePaymentStatus,
  RideStatus,
} from "@prisma/client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

function money(cents: number | null | undefined) {
  const v = typeof cents === "number" && Number.isFinite(cents) ? cents : 0;
  return (v / 100).toFixed(2);
}

function normalizeCents(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.max(0, Math.round(v))
    : 0;
}

function displayMoney(cents: number | null | undefined): string {
  if (typeof cents !== "number" || !Number.isSafeInteger(cents)) return "Not available";
  return cents < 0 ? `-$${money(-cents)}` : `$${money(cents)}`;
}

export default async function RideDetailPage({ params }: Props) {
  const session = await getServerSession(authOptions);
  const user = session?.user as { id?: unknown; role?: unknown } | undefined;
  if (typeof user?.id !== "string" || !user.id) redirect("/api/auth/signin");
  if (user.role !== "DRIVER") notFound();
  const { id } = await params;
  if (!id) notFound();

  const ride = await prisma.ride.findUnique({
    where: { id },
    include: {
      rider: true,
      driver: true,
      conversations: {
        take: 1,
        orderBy: { createdAt: "desc" },
        select: { id: true },
      },
    },
  });

  if (!ride || ride.driverId !== user.id) notFound();

  // Completed ride earnings use the same read-only ledger as the dashboard,
  // Driver Payments and Account Billing. Never choose an arbitrary duplicate.
  const ledgerRows = ride.status === RideStatus.COMPLETED
    ? (await buildDriverPayoutView(user.id)).transactions.filter(row => row.rideId === id)
    : [];
  const uniqueLedgerRow = ledgerRows.length === 1 ? ledgerRows[0] : null;

  const booking = await prisma.booking.findFirst({
    where: {
      rideId: id,
      ...(uniqueLedgerRow ? { id: uniqueLedgerRow.bookingId } : {}),
      status: { in: [BookingStatus.ACCEPTED, BookingStatus.COMPLETED] },
    },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      riderId: true,
      paymentType: true,
      originalPaymentType: true,
      cashDiscountBps: true,
      baseAmountCents: true,
      discountCents: true,
      finalAmountCents: true,
      cashNotPaidAt: true,
      cashDiscountRevokedAt: true,
      cashNotPaidReason: true,
      cashNotPaidNote: true,
      fallbackCardChargedAt: true,
    },
  });

  const ledger = uniqueLedgerRow && booking?.id === uniqueLedgerRow.bookingId
    ? uniqueLedgerRow : null;
  const paymentRiderId = booking?.riderId ?? ride.riderId;

  const latestRidePayment =
    booking?.paymentType === PaymentType.CARD && paymentRiderId
      ? await prisma.ridePayment.findFirst({
          where: {
            rideId: id,
            paymentType: PaymentType.CARD,
            riderId: paymentRiderId,
          },
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            status: true,
            provider: true,
            stripePaymentIntentId: true,
            stripeChargeId: true,
            baseAmountCents: true,
            discountCents: true,
            finalAmountCents: true,
            tipAmountCents: true,
            tipPercent: true,
            tipStatus: true,
            capturedAt: true,
          },
        })
      : null;

  const dispute = booking
    ? await prisma.dispute.findFirst({
        where: {
          bookingId: booking.id,
          rideId: id,
          status: DisputeStatus.RESOLVED_RIDER,
          refundIssued: true,
        },
        orderBy: {
          refundIssuedAt: "desc",
        },
        select: {
          id: true,
          status: true,
          refundIssued: true,
          refundAmountCents: true,
          refundIssuedAt: true,
          resolvedAt: true,
          adminNotes: true,
        },
      })
    : null;

  const conversationId = ride.conversations?.[0]?.id ?? null;

  const isCompletedOrCancelled =
    ride.status === RideStatus.COMPLETED || ride.status === RideStatus.CANCELLED;

  const chatHref = conversationId
    ? `/chat/${conversationId}?role=driver${isCompletedOrCancelled ? "&readonly=1" : ""}`
    : null;

  const receiptHref =
    ride.status === RideStatus.COMPLETED && booking?.id
      ? `/receipt/${booking.id}?autoprint=1`
      : null;

  const startedAt = ride.tripStartedAt ?? ride.departureTime;
  const completedAt = ride.tripCompletedAt ?? ride.updatedAt;

  const durationMs =
    ride.tripStartedAt && ride.tripCompletedAt
      ? ride.tripCompletedAt.getTime() - ride.tripStartedAt.getTime()
      : 0;

  const durationMinutes = durationMs > 0 ? durationMs / 1000 / 60 : 0;

  function formatDuration(minutes: number) {
    if (minutes <= 0) return "n/a";
    const totalMinutes = Math.round(minutes);
    const hours = Math.floor(totalMinutes / 60);
    const mins = totalMinutes % 60;
    if (hours === 0) return `${mins} min`;
    return `${hours}h ${mins}m`;
  }

  const distanceMiles = ride.distanceMiles ?? 0;
  const rideEstimateCents = normalizeCents((ride as any).totalPriceCents);

  function availableCents(value: number | null | undefined): number | null {
    return typeof value === "number" && Number.isFinite(value)
      ? Math.max(0, Math.round(value)) : null;
  }
  const baseCents = availableCents(latestRidePayment?.baseAmountCents)
    ?? availableCents(booking?.baseAmountCents) ?? rideEstimateCents;
  const discountCents = availableCents(latestRidePayment?.discountCents)
    ?? availableCents(booking?.discountCents) ?? 0;
  const tipCents = normalizeCents(latestRidePayment?.tipAmountCents);
  const fareAfterDiscount = availableCents(booking?.finalAmountCents)
    ?? Math.max(0, baseCents - discountCents);
  const estimatedTotalCents = fareAfterDiscount + tipCents;
  const fallbackCharged = Boolean(booking?.cashNotPaidAt && booking?.fallbackCardChargedAt);
  const originallyCash = booking?.originalPaymentType === PaymentType.CASH;
  const originallyCard = booking?.originalPaymentType === PaymentType.CARD;
  const switchedToCardFallback = originallyCash && booking?.paymentType === PaymentType.CARD && fallbackCharged;

  // Card history is separate from earnings. A refunded capture remains a
  // historical capture; the gross cash-preserved fare is not that card charge.
  const localCapturedAmountCents = latestRidePayment?.provider === "STRIPE" &&
    (latestRidePayment.status === RidePaymentStatus.SUCCEEDED ||
      latestRidePayment.status === RidePaymentStatus.REFUNDED) &&
    latestRidePayment.capturedAt && latestRidePayment.stripePaymentIntentId &&
    latestRidePayment.stripeChargeId &&
    Number.isSafeInteger(latestRidePayment.finalAmountCents) &&
    (latestRidePayment.finalAmountCents ?? 0) > 0
      ? latestRidePayment.finalAmountCents : null;
  const recordedCardAmountCents = switchedToCardFallback
    ? ledger?.recordedFallbackCardAmountCents ?? null
    : localCapturedAmountCents;
  const cardCaptured = recordedCardAmountCents !== null && latestRidePayment?.status === RidePaymentStatus.SUCCEEDED;
  const refundAmountCents = normalizeCents(dispute?.refundAmountCents);
  const refundedAfterDispute = Boolean(dispute?.refundIssued && refundAmountCents > 0);
  const refundMatchesLedger = refundedAfterDispute && ledger?.refundIssued === true &&
    ledger.refundAmountCents === refundAmountCents &&
    ledger.refundIssuedAt !== null && ledger.refundIssuedAt === dispute?.refundIssuedAt?.toISOString();
  const netCardAfterRefundCents = refundMatchesLedger && recordedCardAmountCents !== null &&
    refundAmountCents <= recordedCardAmountCents ? recordedCardAmountCents - refundAmountCents : null;
  const preservedCashAccounting = ledger?.settlementType === "CASH_PRESERVED";
  const driverEarningsCents = ledger ? ledger.netAmountCents - ledger.driverDisputeFeeCents : null;
  const paymentFailed = latestRidePayment != null &&
    latestRidePayment.status === RidePaymentStatus.FAILED;
  const refreshPayment = ride.status === RideStatus.COMPLETED && booking?.paymentType === PaymentType.CARD &&
    !refundedAfterDispute && !cardCaptured &&
    (latestRidePayment?.status === RidePaymentStatus.AUTHORIZED || latestRidePayment?.status === RidePaymentStatus.PENDING);
  const stripeLabel = !ledger ? "Not available" : ledger.cardFeeHold
    ? ledger.rideProcessingStatus ?? "Review required"
    : ledger.cardDeductedCents > 0 ? displayMoney(ledger.cardDeductedCents)
    : ledger.rideProcessingCents != null ? displayMoney(ledger.rideProcessingCents) + " (not deducted)"
    : ledger.rideProcessingStatus ?? "—";

  const originalSelectionLabel = originallyCash
    ? "CASH"
    : originallyCard
    ? "CARD"
    : booking?.paymentType === PaymentType.CARD
    ? "CARD"
    : booking?.paymentType === PaymentType.CASH
    ? "CASH"
    : "n/a";

  let processingLabel = "Standard settlement";
  if (switchedToCardFallback && refundedAfterDispute) {
    processingLabel = "Fallback card charge and refund recorded";
  } else if (switchedToCardFallback) {
    processingLabel = "Fallback card charge recorded";
  } else if (booking?.paymentType === PaymentType.CARD) {
    processingLabel = refundedAfterDispute ? "Card refund recorded" : cardCaptured ? "Card payment captured (recorded)" : paymentFailed ? "Payment needs review" : "Awaiting final card capture";
  } else if (booking?.paymentType === PaymentType.CASH) {
    processingLabel = "Cash settlement";
  }

  let finalOutcomeLabel = "Not finalized";
  if (ride.status === RideStatus.CANCELLED) finalOutcomeLabel = "Cancelled";
  else if (ride.status === RideStatus.COMPLETED) {
    if (!ledger || ledger.settlementType === "UNKNOWN") finalOutcomeLabel = "Accounting requires review";
    else if (preservedCashAccounting) finalOutcomeLabel = "CASH preserved";
    else if (ledger.settlementType === "CASH_COLLECTED") finalOutcomeLabel = "Cash collected";
    else if (ledger.settlementType === "REFUND_ADJUSTED") finalOutcomeLabel = "Refund adjusted";
    else if (ledger.settlementType === "CARD_PAYOUT") finalOutcomeLabel = ledger.payoutEligible
      ? "CARD settled (recorded)" : ledger.exclusionReason ?? "Card payment requires review";
  }

  const summaryLabel = ride.status === RideStatus.CANCELLED ? "Recorded estimate (not a charge)"
    : preservedCashAccounting ? "Preserved cash fare"
    : refundedAfterDispute ? "Card amount after refund"
    : recordedCardAmountCents !== null ? "Card charge (recorded)"
    : ledger?.settlementType === "CASH_COLLECTED" ? "Cash fare (recorded)"
    : "Current fare estimate";
  const summaryAmountCents = ride.status === RideStatus.CANCELLED ? estimatedTotalCents
    : preservedCashAccounting ? ledger?.grossAmountCents ?? null
    : refundedAfterDispute ? netCardAfterRefundCents
    : recordedCardAmountCents !== null ? recordedCardAmountCents
    : ledger?.settlementType === "CASH_COLLECTED" ? ledger.grossAmountCents : estimatedTotalCents;
  const summaryNote = ride.status === RideStatus.CANCELLED ? "Ride cancelled"
    : preservedCashAccounting ? "Fallback card refunded. Cash preserved; no bank payout."
    : refundedAfterDispute ? netCardAfterRefundCents === null ? "Refund reconciliation required" : "Recorded card amount less refund, before processing fees"
    : cardCaptured ? "Card capture recorded"
    : ledger?.settlementType === "CASH_COLLECTED" ? "Collected directly in cash"
    : "Final payment has not been confirmed";

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <DriverRideAutoRefresh enabled={refreshPayment || ride.status === RideStatus.IN_ROUTE || ride.status === RideStatus.ACCEPTED} />
      <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
        <Link
          href="/driver/dashboard"
          className="inline-flex items-center text-sm text-slate-600 hover:text-slate-900"
        >
          <span className="mr-1">←</span>
          Back to dashboard
        </Link>

        <header className="space-y-2">
          <h1 className="text-2xl font-semibold text-slate-900">Ride details</h1>
          <p className="text-sm text-slate-600">
            {ride.originCity} → {ride.destinationCity}
          </p>
          <p className="text-xs text-slate-500">
            Ride ID: <span className="font-mono">{ride.id}</span>
          </p>

          <div className="flex flex-wrap gap-2 pt-2">
            {chatHref ? (
              <Link
                href={chatHref}
                className="inline-flex items-center rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-900 hover:bg-slate-50"
              >
                View chat {isCompletedOrCancelled ? "(read-only)" : ""}
              </Link>
            ) : (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-4 py-2 text-xs text-slate-500">
                No chat available
              </span>
            )}

            {receiptHref ? (
              <Link
                href={receiptHref}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center rounded-full bg-indigo-600 px-4 py-2 text-xs font-medium text-white hover:bg-indigo-700"
              >
                View receipt
              </Link>
            ) : (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-white px-4 py-2 text-xs text-slate-500">
                Receipt not available
              </span>
            )}
          </div>
        </header>

        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Trip status
              </p>
              <p className="text-sm font-semibold text-slate-900">{ride.status}</p>
            </div>

            <div className="text-right">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {summaryLabel}
              </p>
              <p className="text-lg font-semibold text-slate-900">
                {displayMoney(summaryAmountCents)}
              </p>
              <p className="text-[11px] text-slate-500">
                {summaryNote}
              </p>
            </div>
          </div>

          <div className="grid gap-2 text-sm text-slate-700 sm:grid-cols-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Original payment selection
              </p>
              <p className="mt-1 font-semibold">{originalSelectionLabel}</p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Processing path
              </p>
              <p className="mt-1 font-semibold">{processingLabel}</p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Final accounting outcome
              </p>
              <p className="mt-1 font-semibold">{finalOutcomeLabel}</p>
            </div>
          </div>

          <div className="grid gap-2 text-sm text-slate-700 sm:grid-cols-5">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {switchedToCardFallback ? "Fallback card base fare" : "Base fare"}
              </p>
              <p className="mt-1 font-semibold">${money(baseCents)}</p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Tip
              </p>
              <p className="mt-1 font-semibold">${money(tipCents)}</p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {switchedToCardFallback ? "Fallback card discount" : "Discount"}
              </p>
              <p className="mt-1 font-semibold">
                {discountCents > 0 ? `-$${money(discountCents)}` : "$0.00"}
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Stripe processing fee
              </p>
              <p className="mt-1 font-semibold">
                {stripeLabel}
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {ledger?.cardFeeHold ? "Provisional earnings" : ledger?.settlementType === "UNKNOWN" ? "Ledger earnings (review)" : "Driver earnings after fees"}
              </p>
              <p className="mt-1 font-semibold">
                {displayMoney(driverEarningsCents)}
              </p>
            </div>
          </div>

          {latestRidePayment?.tipStatus ? (
            <div className="grid gap-2 pt-1 text-sm text-slate-700 sm:grid-cols-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Tip status
                </p>
                <p className="mt-1 font-semibold">{latestRidePayment.tipStatus}</p>
              </div>

              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Tip percent
                </p>
                <p className="mt-1 font-semibold">
                  {typeof latestRidePayment.tipPercent === "number"
                    ? `${latestRidePayment.tipPercent}%`
                    : "n/a"}
                </p>
              </div>

              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                  Payment captured
                </p>
                <p className="mt-1 font-semibold">
                  {latestRidePayment.capturedAt
                    ? latestRidePayment.capturedAt.toLocaleString()
                    : "n/a"}
                </p>
              </div>
            </div>
          ) : null}

          <div className="grid gap-4 pt-2 text-sm text-slate-700 sm:grid-cols-3">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Distance
              </p>
              <p className="mt-1 font-semibold">
                {ride.distanceMiles != null ? `${distanceMiles.toFixed(2)} miles` : "n/a"}
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Duration
              </p>
              <p className="mt-1 font-semibold">{formatDuration(durationMinutes)}</p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Passenger count
              </p>
              <p className="mt-1 font-semibold">{ride.passengerCount}</p>
            </div>
          </div>
        </section>

        {switchedToCardFallback ? (
          <section className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-amber-800">
              Cash fallback charge
            </h2>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-xs text-amber-700">Original payment selection</p>
                <p className="mt-1 font-medium">CASH</p>
              </div>
              <div>
                <p className="text-xs text-amber-700">Fallback card charged amount</p>
                <p className="mt-1 font-medium">{displayMoney(recordedCardAmountCents)}</p>
              </div>
              <div>
                <p className="text-xs text-amber-700">Cash not paid at</p>
                <p className="mt-1 font-medium">
                  {booking?.cashNotPaidAt?.toLocaleString() ?? "n/a"}
                </p>
              </div>
              <div>
                <p className="text-xs text-amber-700">Fallback card charged at</p>
                <p className="mt-1 font-medium">
                  {booking?.fallbackCardChargedAt?.toLocaleString() ?? "n/a"}
                </p>
              </div>
              <div>
                <p className="text-xs text-amber-700">Reason</p>
                <p className="mt-1 font-medium">{booking?.cashNotPaidReason ?? "n/a"}</p>
              </div>
              <div>
                <p className="text-xs text-amber-700">Driver/Admin note</p>
                <p className="mt-1 font-medium">{booking?.cashNotPaidNote ?? "n/a"}</p>
              </div>
            </div>
          </section>
        ) : null}

        {refundedAfterDispute ? (
          <section className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
              Refund after dispute
            </h2>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <p className="text-xs text-emerald-700">Refund recorded</p>
                <p className="mt-1 font-medium">Yes</p>
              </div>
              <div>
                <p className="text-xs text-emerald-700">Refund amount</p>
                <p className="mt-1 font-medium">-${money(refundAmountCents)}</p>
              </div>
              <div>
                <p className="text-xs text-emerald-700">Refund issued at</p>
                <p className="mt-1 font-medium">
                  {dispute?.refundIssuedAt?.toLocaleString() ?? "n/a"}
                </p>
              </div>
              <div>
                <p className="text-xs text-emerald-700">Dispute resolved at</p>
                <p className="mt-1 font-medium">
                  {dispute?.resolvedAt?.toLocaleString() ?? "n/a"}
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-white/70 p-3">
              <div className="flex items-center justify-between">
                <span>Original captured amount</span>
                <span className="font-semibold">{displayMoney(recordedCardAmountCents)}</span>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span>Refund after dispute</span>
                <span className="font-semibold">-${money(refundAmountCents)}</span>
              </div>
              <div className="mt-2 flex items-center justify-between border-t border-emerald-200 pt-2">
                <span className="font-semibold">Card amount after refund (before processing fees)</span>
                <span className="font-semibold">{displayMoney(netCardAfterRefundCents)}</span>
              </div>
            </div>

            {!refundMatchesLedger || netCardAfterRefundCents === null ? (
              <p className="text-xs text-amber-900">Card charge/refund reconciliation is incomplete. Recorded amounts are not a live Stripe balance.</p>
            ) : null}
          </section>
        ) : null}

        {ride.status === RideStatus.COMPLETED ? (
          <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-sm">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Driver accounting</h2>
            {ledger ? (
              <>
                <div className="space-y-2 rounded-xl border border-slate-200 p-3">
                  <div className="flex justify-between gap-3">
                    <span>{preservedCashAccounting ? "Preserved cash fare" : "Ledger gross amount"}</span>
                    <span className="font-semibold">{displayMoney(ledger.grossAmountCents)}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span>HDRIVEN usage fee</span>
                    <span>{displayMoney(-ledger.serviceFeeCents)}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span>Stripe processing fee (CARD)</span>
                    <span>{ledger.cardDeductedCents > 0 ? displayMoney(-ledger.cardDeductedCents) : stripeLabel}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span>Earnings before refund adjustment</span>
                    <span>{displayMoney(ledger.netAmountCents)}</span>
                  </div>
                  <div className="flex justify-between gap-3">
                    <span>Refund processing adjustment</span>
                    <span className={ledger.driverDisputeFeeCents > 0 ? "text-rose-700" : undefined}>{displayMoney(-ledger.driverDisputeFeeCents)}</span>
                  </div>
                  <div className="flex justify-between gap-3 border-t border-slate-200 pt-2 font-semibold">
                    <span>{ledger.cardFeeHold ? "Provisional earnings" : ledger.settlementType === "UNKNOWN" ? "Ledger earnings (review required)" : "Driver earnings after fees"}</span>
                    <span>{displayMoney(driverEarningsCents)}</span>
                  </div>
                </div>
                <p className="text-xs text-slate-600">
                  {preservedCashAccounting ? "Cash preserved. No bank payout for this ride."
                    : ledger.payoutEligible ? "Eligible in the current driver ledger; not a bank payout confirmation."
                    : ledger.exclusionReason ?? "Not eligible for bank payout in the current driver ledger."}
                </p>
                {!ledger.payoutEligible && ledger.settlementType === "CARD_PAYOUT" ? (
                  <p className="text-xs text-amber-900">Earnings are expected, not confirmed for bank payout.</p>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-amber-900" role="status">A unique matching driver accounting entry is unavailable. Earnings require reconciliation; no estimated fare was substituted.</p>
            )}
          </section>
        ) : null}

        <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-sm">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Timing
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="text-xs text-slate-500">Scheduled departure</p>
              <p className="mt-1 font-medium">{ride.departureTime.toLocaleString()}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Trip started</p>
              <p className="mt-1 font-medium">
                {startedAt ? startedAt.toLocaleString() : "n/a"}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Trip completed</p>
              <p className="mt-1 font-medium">
                {completedAt ? completedAt.toLocaleString() : "n/a"}
              </p>
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}