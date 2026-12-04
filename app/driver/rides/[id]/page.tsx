// app/driver/rides/[id]/page.tsx

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import DriverRideAutoRefresh from "@/components/driver/DriverRideAutoRefresh";
import { prisma } from "@/lib/prisma";
import {
  BookingStatus,
  DisputeStatus,
  PaymentType,
  RidePaymentStatus,
  RideStatus,
} from "@prisma/client";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

const PLATFORM_FEE_BPS = 1000;

function money(cents: number | null | undefined) {
  const v = typeof cents === "number" && Number.isFinite(cents) ? cents : 0;
  return (v / 100).toFixed(2);
}

function normalizeCents(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.max(0, Math.round(v))
    : 0;
}

function computeDriverSplit(grossAmountCents: number, tipAmountCents = 0) {
  const gross = Math.max(0, Math.round(grossAmountCents));
  const tip = Math.min(gross, Math.max(0, Math.round(tipAmountCents)));
  const fee = Math.round((gross - tip) * (PLATFORM_FEE_BPS / 10000));
  const net = Math.max(0, gross - fee);

  return {
    grossAmountCents: gross,
    serviceFeeCents: fee,
    netAmountCents: net,
  };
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

  const booking = await prisma.booking.findFirst({
    where: {
      rideId: id,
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
  const cardCaptured = latestRidePayment?.status === RidePaymentStatus.SUCCEEDED
    && Boolean(latestRidePayment.capturedAt);
  const baseCents = availableCents(latestRidePayment?.baseAmountCents)
    ?? availableCents(booking?.baseAmountCents) ?? rideEstimateCents;
  const discountCents = availableCents(latestRidePayment?.discountCents)
    ?? availableCents(booking?.discountCents) ?? 0;
  const tipCents = normalizeCents(latestRidePayment?.tipAmountCents);
  const fareAfterDiscount = availableCents(booking?.finalAmountCents)
    ?? Math.max(0, baseCents - discountCents);
  const totalChargedCents = cardCaptured
    ? availableCents(latestRidePayment?.finalAmountCents) ?? fareAfterDiscount + tipCents
    : fareAfterDiscount + tipCents;
  const paymentConfirmed = booking?.paymentType === PaymentType.CARD
    ? cardCaptured : booking?.paymentType === PaymentType.CASH && ride.status === RideStatus.COMPLETED;
  const paymentFailed = latestRidePayment != null && !cardCaptured
    && latestRidePayment.status !== RidePaymentStatus.AUTHORIZED
    && latestRidePayment.status !== RidePaymentStatus.PENDING;
  const refreshPayment = booking?.paymentType === PaymentType.CARD && !cardCaptured;

  const convenienceFeeCents = Math.max(
    0,
    totalChargedCents - Math.max(0, baseCents - discountCents) - tipCents
  );

  const fallbackCharged = Boolean(booking?.cashNotPaidAt && booking?.fallbackCardChargedAt);
  const originallyCash = booking?.originalPaymentType === PaymentType.CASH;
  const originallyCard = booking?.originalPaymentType === PaymentType.CARD;

  const switchedToCardFallback =
    originallyCash && booking?.paymentType === PaymentType.CARD && fallbackCharged;

  const refundAmountCents = Math.min(
    normalizeCents(dispute?.refundAmountCents),
    totalChargedCents
  );
  const refundedAfterDispute = Boolean(dispute?.refundIssued && refundAmountCents > 0);

  const netCardProcessorResultCents = Math.max(0, totalChargedCents - refundAmountCents);

  const originalDriverSplit = computeDriverSplit(totalChargedCents, tipCents);

  const preservedCashAccounting = switchedToCardFallback && refundedAfterDispute;

  const effectiveDriverSplit = preservedCashAccounting
    ? originalDriverSplit
    : computeDriverSplit(netCardProcessorResultCents, Math.min(tipCents, netCardProcessorResultCents));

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
    processingLabel = "Fallback card charged, then refunded after dispute";
  } else if (switchedToCardFallback) {
    processingLabel = "Fallback card charged after unpaid cash";
  } else if (booking?.paymentType === PaymentType.CARD) {
    processingLabel = cardCaptured ? "Card payment captured" : paymentFailed ? "Payment needs review" : "Awaiting final card capture";
  } else if (booking?.paymentType === PaymentType.CASH) {
    processingLabel = "Cash settlement";
  }

  let finalOutcomeLabel = cardCaptured ? "CARD settled" : paymentFailed ? "Payment needs review" : "Awaiting capture";
  if (preservedCashAccounting) {
    finalOutcomeLabel = "CASH preserved";
  } else if (booking?.paymentType === PaymentType.CASH) {
    finalOutcomeLabel = "CASH settled";
  }

  const effectivePlatformFeeCents = preservedCashAccounting
    ? originalDriverSplit.serviceFeeCents
    : effectiveDriverSplit.serviceFeeCents;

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
                {paymentConfirmed ? "Total charged" : "Current total"}
              </p>
              <p className="text-lg font-semibold text-slate-900">
                ${money(totalChargedCents)}
              </p>
              <p className="text-[11px] text-slate-500">
                {paymentConfirmed ? "Payment recorded" : "Final payment has not been confirmed"}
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
                Base fare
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
                Discount
              </p>
              <p className="mt-1 font-semibold">
                {discountCents > 0 ? `-$${money(discountCents)}` : "$0.00"}
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Convenience fee
              </p>
              <p className="mt-1 font-semibold">
                {convenienceFeeCents > 0 ? `$${money(convenienceFeeCents)}` : "$0.00"}
              </p>
            </div>

            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {paymentConfirmed ? "Driver earnings" : "Estimated driver earnings"}
              </p>
              <p className="mt-1 font-semibold">
                ${money(effectiveDriverSplit.netAmountCents)}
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
                <p className="mt-1 font-medium">${money(totalChargedCents)}</p>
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
                <span className="font-semibold">${money(totalChargedCents)}</span>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span>Refund after dispute</span>
                <span className="font-semibold">-${money(refundAmountCents)}</span>
              </div>
              <div className="mt-2 flex items-center justify-between border-t border-emerald-200 pt-2">
                <span className="font-semibold">Net card processor result</span>
                <span className="font-semibold">${money(netCardProcessorResultCents)}</span>
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200 bg-white/70 p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                Driver payout effect
              </p>
              <div className="mt-2 space-y-1">
                <div className="flex items-center justify-between">
                  <span>Original driver earnings</span>
                  <span className="font-semibold">
                    ${money(originalDriverSplit.netAmountCents)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>
                    {preservedCashAccounting
                      ? "Effective driver earnings (cash preserved)"
                      : "Effective driver earnings"}
                  </span>
                  <span className="font-semibold">
                    ${money(effectiveDriverSplit.netAmountCents)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>
                    {preservedCashAccounting ? "Platform fee preserved" : "Effective platform fee"}
                  </span>
                  <span className="font-semibold">
                    ${money(effectivePlatformFeeCents)}
                  </span>
                </div>
              </div>

              <p className="mt-3 text-xs text-emerald-800">
                {preservedCashAccounting
                  ? "The fallback card charge was refunded, but the ride still remains cash-preserved for driver earnings and platform fee accounting."
                  : "The refund changed the card-side result and the effective payout values."}
              </p>
            </div>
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