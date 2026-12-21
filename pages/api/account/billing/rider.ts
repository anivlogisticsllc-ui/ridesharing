// pages/api/account/billing/rider.ts
import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "../../auth/[...nextauth]";
import { prisma } from "../../../../lib/prisma";
import { isCancellationFeeResolved, type CancellationBalanceRow } from "../../../../lib/payments/outstandingCancellationFees";
import { isRecordedUncapturedAuthorizationCancellation } from "../../../../lib/payments/recordedAuthorizationCancellation";
import {
  BookingStatus,
  DisputeStatus,
  PaymentType,
  RefundStatus,
  RidePaymentStatus,
  RideStatus,
} from "@prisma/client";

type RiderPaymentType = "CARD" | "CASH" | "UNKNOWN";

type RiderBillingRow = {
  id: string;
  createdAt: string;
  status: string;
  currency: string;

  amountCents: number | null;
  baseFareCents: number;
  tipCents: number;
  discountCents: number;
  convenienceFeeCents: number;
  totalChargedCents: number | null;

  paymentType: RiderPaymentType;
  tipStatus?: string | null;
  tipPercent?: number | null;

  refundIssued?: boolean;
  refundAmountCents?: number;
  refundIssuedAt?: string | null;
  originalAmountCents?: number | null;
  netAmountCents: number | null;
  cashPreserved?: boolean;
  accountingReviewReason?: string | null;
  cancellationState?: "AUTHORIZATION_CANCELED" | "REVIEW_REQUIRED" | null;
  authorizationCanceledAt?: string | null;
  authorizationAmountCents?: number | null;
  estimatedFareCents?: number | null;
  cancellationFeeState?: "PAID" | "WAIVED" | "PENDING" | "REVIEW_REQUIRED";
  cancellationFeeCents?: number;
  originalRidePaymentType?: string;
  recordedCancellationCaptureCents?: number | null;

  ride: {
    id: string;
    tripCompletedAt?: string | null;
    departureTime: string | null;
    originCity: string | null;
    destinationCity: string | null;
    status: string | null;
  } | null;

  paymentMethod: {
    id: string;
    brand: string | null;
    last4: string | null;
    expMonth: number | null;
    expYear: number | null;
    provider: string;
  } | null;
};

type RiderBillingResponse =
  | { ok: true; completedNet: Record<string, { cents: number; review: boolean; known: boolean }>; limited: boolean }
  | {
      ok: true;
      payments: RiderBillingRow[];
      summary: {
        count: number;
        cancelledRideCount: number;
        totalAmountCents: number;
      };
    }
  | { ok: false; error: string };

function toIso(d: Date | null | undefined) {
  return d ? d.toISOString() : null;
}

function normalizeCurrency(v: string | null | undefined) {
  return (v || "USD").toUpperCase();
}

function asCents(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.max(0, Math.round(v))
    : 0;
}

function derivePaymentType(args: {
  paymentType: unknown;
  hasPaymentMethod: boolean;
  stripePaymentIntentId?: string | null;
}): RiderPaymentType {
  if (args.paymentType === PaymentType.CASH || args.paymentType === "CASH") return "CASH";
  if (args.paymentType === PaymentType.CARD || args.paymentType === "CARD") return "CARD";
  if (args.hasPaymentMethod) return "CARD";
  if (args.stripePaymentIntentId) return "CARD";
  return "UNKNOWN";
}

// Cancellation fee is the monetary source of truth, not the original fare or hold.
// Keep the existing fare accounting separate. A disputed or ambiguous capture
// is shown for review, not counted as settled or assumed to be zero.
type FeeHistory = CancellationBalanceRow & {
  id: string; rideId: string; currency: string; cancelledAt: Date;
  originalPaymentType: string; reviewReason: string | null;
  ride: { id: string; departureTime: Date | null; originCity: string | null; destinationCity: string | null; status: string };
};
function cancellationHistoryRow(f: FeeHistory, conflictingChargeEvidence = false): RiderBillingRow {
  const valid = f.currency.toLowerCase() === "usd" && f.feeAmountCents === 300 && f.ride.status === "CANCELLED";
  const noCapture = (f.capturedAmountCents === null || f.capturedAmountCents === 0) &&
    !f.capturedAt && !f.stripeChargeId && f.refundedAmountCents === 0;
  const paid = valid && !conflictingChargeEvidence && !f.reviewReason && f.status !== "WAIVED" &&
    isCancellationFeeResolved(f) && Boolean(f.stripeChargeId?.startsWith("ch_"));
  const waived = valid && !conflictingChargeEvidence && f.status === "WAIVED" && noCapture && Boolean(f.reconciledAt) && !f.reviewReason;
  const pending = valid && !conflictingChargeEvidence && noCapture && ["PENDING", "PROCESSING", "FAILED"].includes(f.status);
  const state = paid ? "PAID" : waived ? "WAIVED" : pending ? "PENDING" : "REVIEW_REQUIRED";
  const net = paid ? f.feeAmountCents : waived ? 0 : null;
  return {
    id: `cancellation_fee:${f.id}`, createdAt: f.cancelledAt.toISOString(),
    status: paid ? "SUCCEEDED" : waived ? "WAIVED" : pending && f.status === "FAILED" ? "FAILED" : "PENDING",
    currency: normalizeCurrency(f.currency), amountCents: net, totalChargedCents: net, netAmountCents: net,
    baseFareCents: 0, tipCents: 0, discountCents: 0, convenienceFeeCents: 0,
    cancellationFeeState: state, cancellationFeeCents: f.feeAmountCents,
    originalRidePaymentType: f.originalPaymentType, recordedCancellationCaptureCents: f.capturedAmountCents,
    // Even an originally CASH ride has a card-collected cancellation fee.
    paymentType: "CARD", paymentMethod: null,
    ride: { ...f.ride, departureTime: toIso(f.ride.departureTime) },
  };
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<RiderBillingResponse>
) {
  try {
    if (req.method !== "GET") {
      res.setHeader("Allow", "GET");
      return res.status(405).json({ ok: false, error: "Method not allowed" });
    }

    const session = await getServerSession(req, res, authOptions);
    const userId = (session?.user as { id?: string } | undefined)?.id;
    const role = (session?.user as { role?: "RIDER" | "DRIVER" | "ADMIN" } | undefined)?.role;

    if (!userId) {
      return res.status(401).json({ ok: false, error: "Not authenticated" });
    }

    if (role !== "RIDER") {
      return res.status(403).json({ ok: false, error: "Rider access only" });
    }

    const take = Math.min(Number(req.query.take ?? 500) || 500, 1000);


    const cancellationFees = await prisma.rideCancellationFee.findMany({
      where: { riderId: userId }, orderBy: { cancelledAt: "desc" }, take,
      select: {
        id: true, rideId: true, currency: true, cancelledAt: true, originalPaymentType: true,
        status: true, feeAmountCents: true, capturedAmountCents: true, refundedAmountCents: true,
        capturedAt: true, reconciledAt: true, stripeChargeId: true, reviewReason: true,
        ride: { select: { id: true, departureTime: true, originCity: true, destinationCity: true, status: true } },
      },
    });
    const feeChargeByRide = new Map(cancellationFees.filter(f => f.stripeChargeId).map(f => [f.rideId, f.stripeChargeId]));
    const ridePayments = await prisma.ridePayment.findMany({
      where: { riderId: userId, status: { not: RidePaymentStatus.CANCELLATION_FEE_CAPTURED },
        OR:[{recoverySource:null},{recoverySource:{paymentId:null}}] },
      orderBy: { createdAt: "desc" },
      take,
      include: {
        ride: {
          select: {
            id: true,
            tripCompletedAt: true,
            departureTime: true,
            originCity: true,
            destinationCity: true,
            status: true,
            updatedAt: true,
          },
        },
        paymentMethod: {
          select: {
            id: true,
            provider: true,
            brand: true,
            last4: true,
            expMonth: true,
            expYear: true,
          },
        },
        disputes: { select: { id: true } },
        refunds: {
          select: {
            id: true,
            amountCents: true,
            currency: true,
            status: true,
            provider: true,
            providerRef: true,
            createdAt: true,
            updatedAt: true,
            processorFeeLostCents: true,
          },
        },
      },
    });

    const completedBookings = await prisma.booking.findMany({
      where: {
        riderId: userId,
        status: { in: [BookingStatus.ACCEPTED, BookingStatus.COMPLETED] },
        ride: { status: RideStatus.COMPLETED },
      },
      orderBy: { updatedAt: "desc" },
      take: 1000,
      include: {
        ride: {
          select: {
            id: true,
            tripCompletedAt: true,
            departureTime: true,
            originCity: true,
            destinationCity: true,
            status: true,
          },
        },
      },
    });

    const bookingByRideId = new Map<
      string,
      {
        id: string;
        rideId: string;
        paymentType: PaymentType | null;
        originalPaymentType: PaymentType | null;
        finalAmountCents: number | null;
        baseAmountCents: number | null;
        discountCents: number | null;
        currency: string | null;
        updatedAt: Date;
        ride: {
          id: string;
          tripCompletedAt: Date | null;
          departureTime: Date | null;
          originCity: string | null;
          destinationCity: string | null;
          status: RideStatus | null;
        } | null;
      }
    >();

    for (const b of completedBookings) {
      if (b.rideId && !bookingByRideId.has(b.rideId)) {
        bookingByRideId.set(b.rideId, {
          id: b.id,
          rideId: b.rideId,
          paymentType: b.paymentType,
          originalPaymentType: b.originalPaymentType,
          finalAmountCents: b.finalAmountCents,
          baseAmountCents: b.baseAmountCents,
          discountCents: b.discountCents,
          currency: b.currency,
          updatedAt: b.updatedAt,
          ride: b.ride
            ? {
                id: b.ride.id,
                tripCompletedAt: b.ride.tripCompletedAt,
                departureTime: b.ride.departureTime,
                originCity: b.ride.originCity,
                destinationCity: b.ride.destinationCity,
                status: b.ride.status,
              }
            : null,
        });
      }
    }

    const bookingIds = completedBookings.map((b) => b.id);
    const rideIds = completedBookings
      .map((b) => b.rideId)
      .filter((v): v is string => Boolean(v));

    const disputes =
      bookingIds.length || rideIds.length
        ? await prisma.dispute.findMany({
            where: {
              status: DisputeStatus.RESOLVED_RIDER,
              refundIssued: true,
              OR: [
                ...(bookingIds.length ? [{ bookingId: { in: bookingIds } }] : []),
                ...(rideIds.length ? [{ rideId: { in: rideIds } }] : []),
              ],
            },
            orderBy: [{ refundIssuedAt: "desc" }, { createdAt: "desc" }],
            select: {
              id: true,
              bookingId: true,
              rideId: true,
              ridePaymentId: true,
              refundAmountCents: true,
              refundIssuedAt: true,
              createdAt: true,
            },
          })
        : [];

    // Identify original cash records that were superseded by
    // a verified fallback card payment.
    const supersededCashPaymentIds = new Set<string>();
    const cashPreservedPaymentIds = new Set<string>();
    const cashPreservedCardPaymentIds = new Set<string>();
    const fallbackRideIdsForReview = new Set(
      completedBookings.filter((b) =>
        Boolean(b.cashNotPaidAt) ||
        Boolean(b.fallbackCardChargedAt) ||
        (b.originalPaymentType === PaymentType.CASH &&
          b.paymentType === PaymentType.CARD)
      ).map((b) => b.rideId)
    );

    const visiblePaymentIds = new Set(
      ridePayments.map((p) => p.id)
    );

    const visibleRideIds = new Set(
      ridePayments.map((p) => p.rideId)
    );

    const fallbackBookings = completedBookings.filter(
      (b) =>
        visibleRideIds.has(b.rideId) &&
        b.riderId === userId &&
        b.originalPaymentType === PaymentType.CASH &&
        b.paymentType === PaymentType.CARD &&
        Boolean(b.cashNotPaidAt) &&
        Boolean(b.fallbackCardChargedAt) &&
        Boolean(b.stripePaymentIntentId) &&
        b.stripePaymentIntentStatus === "succeeded"
    );

    if (fallbackBookings.length > 0) {
      const fallbackRideIds = [
        ...new Set(fallbackBookings.map((b) => b.rideId)),
      ];

      const fallbackBookingIds = fallbackBookings.map(
        (b) => b.id
      );

      const [fallbackRidePayments, fallbackDisputes] =
        await Promise.all([
          prisma.ridePayment.findMany({
            where: {
              riderId: userId,
              rideId: { in: fallbackRideIds },
            },
            select: {
              id: true,
              rideId: true,
              riderId: true,
              paymentType: true,
              provider: true,
              currency: true,
              status: true,
              amountCents: true,
              baseAmountCents: true,
              finalAmountCents: true,
              capturedAt: true,
              stripePaymentIntentId: true,
              stripeChargeId: true,
              refunds: {
                select: {
                  id: true,
                  status: true,
                  provider: true,
                  providerRef: true,
                  currency: true,
                  amountCents: true,
                },
              },
            },
          }),

          prisma.dispute.findMany({
            where: {
              OR: [
                { rideId: { in: fallbackRideIds } },
                { bookingId: { in: fallbackBookingIds } },
              ],
            },
            select: {
              id: true,
              rideId: true,
              bookingId: true,
              ridePaymentId: true,
              status: true,
              refundIssued: true,
              refundAmountCents: true,
            },
          }),
        ]);

      for (const booking of fallbackBookings) {
        const matchingBookings = completedBookings.filter(
          (b) => b.rideId === booking.rideId
        );

        // Do not automatically reconcile ambiguous bookings.
        if (matchingBookings.length !== 1) continue;

        const payments = fallbackRidePayments.filter(
          (p) => p.rideId === booking.rideId
        );

        const cashPayments = payments.filter(
          (p) => p.paymentType === PaymentType.CASH
        );

        const cardPayments = payments.filter(
          (p) => p.paymentType === PaymentType.CARD
        );

        // Require one unambiguous cash-to-card conversion.
        if (
          payments.length !== 2 ||
          cashPayments.length !== 1 ||
          cardPayments.length !== 1
        ) {
          continue;
        }

        const cashPayment = cashPayments[0];
        const cardPayment = cardPayments[0];

        const verifiedCashRecord =
          cashPayment.riderId === userId &&
          cashPayment.provider === "CASH" &&
          cashPayment.status === RidePaymentStatus.SUCCEEDED &&
          cashPayment.amountCents > 0 &&
          cashPayment.finalAmountCents ===
            cashPayment.amountCents &&
          cashPayment.baseAmountCents ===
            booking.baseAmountCents &&
          !cashPayment.stripePaymentIntentId &&
          !cashPayment.stripeChargeId &&
          cashPayment.refunds.length === 0 &&
          normalizeCurrency(cashPayment.currency) ===
            normalizeCurrency(booking.currency);

        const verifiedFallbackIdentity =
          cardPayment.riderId === userId &&
          cardPayment.provider === "STRIPE" &&
          (cardPayment.status === RidePaymentStatus.SUCCEEDED ||
            cardPayment.status === RidePaymentStatus.REFUNDED) &&
          Boolean(cardPayment.capturedAt) &&
          Boolean(cardPayment.stripeChargeId) &&
          cardPayment.stripePaymentIntentId ===
            booking.stripePaymentIntentId &&
          asCents(booking.finalAmountCents) > 0 &&
          cardPayment.amountCents ===
            booking.finalAmountCents &&
          cardPayment.finalAmountCents ===
            booking.finalAmountCents &&
          normalizeCurrency(cardPayment.currency) ===
            normalizeCurrency(booking.currency);

        if (!verifiedCashRecord || !verifiedFallbackIdentity) {
          continue;
        }

        const relatedDisputes = fallbackDisputes.filter(
          (d) =>
            d.rideId === booking.rideId ||
            d.bookingId === booking.id
        );

        // A cash record is confirmed only when the matching fallback charge
        // has been fully refunded in a rider-favored dispute.
        const refund = cardPayment.refunds[0];
        const dispute = relatedDisputes[0];
        const fullFallbackRefund =
          cardPayment.refunds.length === 1 &&
          refund?.status === RefundStatus.SUCCEEDED &&
          refund.provider === "STRIPE" &&
          Boolean(refund.providerRef?.startsWith("re_")) &&
          normalizeCurrency(refund.currency) ===
            normalizeCurrency(cardPayment.currency) &&
          refund.amountCents === cardPayment.finalAmountCents &&
          relatedDisputes.length === 1 &&
          dispute?.bookingId === booking.id &&
          dispute.rideId === booking.rideId &&
          dispute.ridePaymentId === cardPayment.id &&
          dispute.status === DisputeStatus.RESOLVED_RIDER &&
          dispute.refundIssued &&
          dispute.refundAmountCents === refund.amountCents;

        if (fullFallbackRefund) {
          if (visiblePaymentIds.has(cardPayment.id) &&
              visiblePaymentIds.has(cashPayment.id)) {
            cashPreservedPaymentIds.add(cashPayment.id);
            cashPreservedCardPaymentIds.add(cardPayment.id);
          }
          continue;
        }

        if (cardPayment.status !== RidePaymentStatus.SUCCEEDED ||
            cardPayment.refunds.length !== 0) continue;

        // Preserve unresolved, refunded or ambiguous cases.
        const disputeAllowsCashSuppression =
          relatedDisputes.length === 0 ||
          (
            relatedDisputes.length === 1 &&
            relatedDisputes.every(
              (d) =>
                d.rideId === booking.rideId &&
                d.bookingId === booking.id &&
                d.ridePaymentId === cardPayment.id &&
                d.status === DisputeStatus.RESOLVED_DRIVER &&
                !d.refundIssued &&
                asCents(d.refundAmountCents) === 0
            )
          );

        if (!disputeAllowsCashSuppression) continue;

        // Never hide cash if its replacement card payment
        // is outside the returned payment history.
        if (!visiblePaymentIds.has(cardPayment.id)) continue;

        supersededCashPaymentIds.add(cashPayment.id);
      }
    }

    const effectiveRidePayments = ridePayments.filter(
      (p) => !supersededCashPaymentIds.has(p.id) &&
        // The fee projection owns this exact charge even if a later payment
        // update changes the original RidePayment status. Preserve other charges.
        !(p.stripeChargeId && feeChargeByRide.get(p.rideId) === p.stripeChargeId)
    );

    const mappedPayments: RiderBillingRow[] = effectiveRidePayments.map((p) => {
      const booking = p.rideId
        ? bookingByRideId.get(p.rideId)
        : undefined;

      const relatedDisputes = disputes.filter(
        (d) => d.rideId === p.rideId
      );
      const paymentType = derivePaymentType({
        paymentType: p.paymentType ?? booking?.paymentType ?? booking?.originalPaymentType,
        hasPaymentMethod: Boolean(p.paymentMethod),
        stripePaymentIntentId: p.stripePaymentIntentId,
      });

      const currency = normalizeCurrency(p.currency || booking?.currency);

      const baseFareCents =
        asCents(p.baseAmountCents) ||
        asCents(booking?.baseAmountCents) ||
        asCents(p.amountCents);

      const tipCents = asCents(p.tipAmountCents);

      const discountCents =
        asCents(p.discountCents) ||
        asCents(booking?.discountCents);

      const totalChargedCents =
        asCents(p.finalAmountCents) ||
        asCents(booking?.finalAmountCents) ||
        Math.max(0, baseFareCents - discountCents + tipCents);

      const convenienceFeeCents = Math.max(
        0,
        totalChargedCents - Math.max(0, baseFareCents - discountCents) - tipCents
      );

      const recordedStatus = String(
        p.status || "UNKNOWN"
      ).toUpperCase();

      const isSettledPayment =
        p.status === RidePaymentStatus.SUCCEEDED ||
        p.status === RidePaymentStatus.REFUNDED;

      const rideCancelled = p.ride?.status === RideStatus.CANCELLED;
      const recordedCancellation = isRecordedUncapturedAuthorizationCancellation(p);
      const cancellationState = recordedCancellation
        ? "AUTHORIZATION_CANCELED" as const
        : rideCancelled || p.status === RidePaymentStatus.CANCELED
          ? "REVIEW_REQUIRED" as const
          : null;

      const successfulRefunds = p.refunds.filter(
        (r) => r.status === RefundStatus.SUCCEEDED
      );

      const validRefunds = successfulRefunds.filter(
        (r) =>
          paymentType === "CARD" &&
          r.provider === "STRIPE" &&
          Boolean(r.providerRef?.startsWith("re_")) &&
          normalizeCurrency(r.currency) === currency &&
          Number.isSafeInteger(r.amountCents) &&
          r.amountCents > 0
      );

      const confirmedRefundCents = validRefunds.reduce(
        (sum, r) => sum + r.amountCents,
        0
      );

      const recordedChargeCents =
        paymentType === "CASH"
          ? asCents(p.finalAmountCents) ||
            asCents(p.amountCents)
          : asCents(p.finalAmountCents);

      let accountingReviewReason: string | null = null;

      if (p.ride?.status === RideStatus.COMPLETED && paymentType === "CARD" &&
          p.status === RidePaymentStatus.AUTHORIZED &&
          (!p.tipEligibleUntil || p.tipEligibleUntil.getTime() <= Date.now())) {
        accountingReviewReason = "Card authorization unresolved after ride completion. Capture is unconfirmed.";
      }

      if (isSettledPayment && recordedChargeCents <= 0) {
        accountingReviewReason =
          "Recorded payment amount requires reconciliation.";
      }

      if (
        isSettledPayment &&
        paymentType === "CARD" &&
        (
          !p.capturedAt ||
          !p.stripePaymentIntentId ||
          p.provider !== "STRIPE"
        )
      ) {
        accountingReviewReason =
          "Card payment capture requires reconciliation.";
      }

      if (
        successfulRefunds.length !== validRefunds.length ||
        confirmedRefundCents > recordedChargeCents ||
        (!isSettledPayment && successfulRefunds.length > 0)
      ) {
        accountingReviewReason =
          "Refund amount or payment identity requires reconciliation.";
      }

      if (
        p.status === RidePaymentStatus.REFUNDED &&
        confirmedRefundCents === 0
      ) {
        accountingReviewReason =
          "Refunded payment has no verified refund record.";
      }

      if (p.refunds.some((r) => r.status === RefundStatus.PENDING ||
          r.status === RefundStatus.FAILED)) {
        accountingReviewReason = "Refund outcome requires reconciliation.";
      }

      // An unresolved cancellation must not be represented as a confirmed zero.
      // Preserve independently confirmed settled amounts and their refund math.
      if (cancellationState === "REVIEW_REQUIRED" && !isSettledPayment) {
        accountingReviewReason = "Cancellation payment outcome requires reconciliation.";
      }

      let netAmountCents: number | null =
        accountingReviewReason
          ? null
          : isSettledPayment
            ? recordedChargeCents - confirmedRefundCents
            : 0;

      const fullyRefunded =
        isSettledPayment &&
        !accountingReviewReason &&
        recordedChargeCents > 0 &&
        confirmedRefundCents === recordedChargeCents;

      const partiallyRefunded =
        isSettledPayment &&
        !accountingReviewReason &&
        confirmedRefundCents > 0 &&
        confirmedRefundCents < recordedChargeCents;

      const cashPreserved =
        paymentType === "CARD" &&
        fullyRefunded &&
        cashPreservedCardPaymentIds.has(p.id);

      if (
        paymentType === "CASH" &&
        fallbackRideIdsForReview.has(p.rideId) &&
        !cashPreservedPaymentIds.has(p.id)
      ) {
        accountingReviewReason =
          "Original cash settlement requires reconciliation.";
      }

      // A review warning and a confirmed monetary total are mutually exclusive.
      if (accountingReviewReason) netAmountCents = null;

      const status =
        recordedCancellation && p.ride?.status === RideStatus.COMPLETED ? "UNCOLLECTED" :
        fullyRefunded
          ? "REFUNDED"
          : partiallyRefunded
            ? "PARTIALLY_REFUNDED"
            : recordedStatus;

      return {
        id: p.id,
        createdAt: toIso(p.createdAt)!,
        status,
        currency,

        amountCents: cancellationState && !isSettledPayment ? netAmountCents : totalChargedCents,
        baseFareCents,
        tipCents,
        discountCents,
        convenienceFeeCents,
        totalChargedCents: cancellationState && !isSettledPayment ? netAmountCents : totalChargedCents,
        cancellationState,
        authorizationCanceledAt: recordedCancellation ? toIso(p.canceledAt) : null,
        authorizationAmountCents: cancellationState && paymentType === "CARD" &&
          p.provider === "STRIPE" && p.stripePaymentIntentId && !isSettledPayment &&
          Number.isSafeInteger(p.amountCents) && p.amountCents > 0 ? p.amountCents : null,
        estimatedFareCents: cancellationState && !isSettledPayment &&
          asCents(p.baseAmountCents) > 0 && asCents(p.baseAmountCents) >= asCents(p.discountCents)
          ? asCents(p.baseAmountCents) - asCents(p.discountCents) : null,

        paymentType,
        tipStatus: p.tipStatus ?? null,
        tipPercent: p.tipPercent ?? null,

        refundIssued: confirmedRefundCents > 0,
        refundAmountCents: confirmedRefundCents,
        refundIssuedAt: toIso(
          relatedDisputes.find((d) =>
            d.bookingId === booking?.id &&
            d.ridePaymentId === p.id &&
            d.refundAmountCents === confirmedRefundCents &&
            confirmedRefundCents > 0
          )?.refundIssuedAt
        ),
        originalAmountCents: cancellationState && !isSettledPayment ? netAmountCents : recordedChargeCents,
        netAmountCents,
        cashPreserved,
        accountingReviewReason,

        ride: p.ride
          ? {
              id: p.ride.id,
              tripCompletedAt: toIso(p.ride.tripCompletedAt),
              departureTime: toIso(p.ride.departureTime),
              originCity: p.ride.originCity,
              destinationCity: p.ride.destinationCity,
              status: p.ride.status ?? null,
            }
          : booking?.ride
          ? {
              id: booking.ride.id,
              tripCompletedAt: toIso(booking.ride.tripCompletedAt),
              departureTime: toIso(booking.ride.departureTime),
              originCity: booking.ride.originCity,
              destinationCity: booking.ride.destinationCity,
              status: booking.ride.status ?? null,
            }
          : null,

        paymentMethod: p.paymentMethod
          ? {
              id: p.paymentMethod.id,
              provider: p.paymentMethod.provider,
              brand: p.paymentMethod.brand,
              last4: p.paymentMethod.last4,
              expMonth: p.paymentMethod.expMonth,
              expYear: p.paymentMethod.expYear,
            }
          : null,
      };
    });

    const chargeExceptions = new Set(ridePayments.filter(p =>
      p.stripeChargeId && feeChargeByRide.get(p.rideId) === p.stripeChargeId &&
      (p.refunds.length > 0 || p.disputes.length > 0 || p.status === RidePaymentStatus.REFUNDED)
    ).map(p => p.rideId));
    mappedPayments.push(...cancellationFees.map(f => cancellationHistoryRow(f, chargeExceptions.has(f.rideId))));
    mappedPayments.sort((a, b) => new Date(b.authorizationCanceledAt || b.createdAt).getTime() -
      new Date(a.authorizationCanceledAt || a.createdAt).getTime());

    if (req.query.view === "completed-net") {
      const totals = new Map<string, { cents: number; review: boolean; known: boolean }>();
      for (const row of mappedPayments) {
        if (!row.ride || row.ride.status !== "COMPLETED" || row.cancellationFeeState) continue;
        const total = totals.get(row.ride.id) ?? { cents: 0, review: false, known: false };
        if (row.netAmountCents == null || row.accountingReviewReason) total.review = true;
        else { total.cents += row.netAmountCents; total.known = true; }
        totals.set(row.ride.id, total);
      }
      res.setHeader("Cache-Control", "private, no-store");
      return res.status(200).json({ ok: true, completedNet: Object.fromEntries(totals), limited: ridePayments.length >= take });
    }

    const summary = {
      count: new Set(
        mappedPayments.filter(row => row.ride?.status !== RideStatus.CANCELLED).map(
          (row) => row.ride?.id || `ungrouped_${row.id}`
        )
      ).size,

      cancelledRideCount: new Set(mappedPayments.filter(row => row.ride?.status === RideStatus.CANCELLED).map(row => row.ride!.id)).size,
      totalAmountCents: mappedPayments.reduce(
        (sum, row) => sum + (row.netAmountCents ?? 0),
        0
      ),
    };

    return res.status(200).json({
      ok: true,
      payments: mappedPayments,
      summary,
    });
  } catch (err) {
    console.error("Rider billing API error:", err);
    return res.status(500).json({
      ok: false,
      error: "Failed to load rider billing",
    });
  }
}