// OATH: Clean replacement file
// FILE: lib/payouts/buildDriverPayoutView.ts

import { cardDeduction } from "@/lib/payments/cardDeduction";
import { feeFor, parseBands, type Band } from "@/lib/payments/usageBands";
import { legacyUsageFee } from "@/lib/payments/rideUsageSnapshot";
import { prisma } from "@/lib/prisma";
import type { Prisma } from "@prisma/client";
import { cancellationPayoutEnabled, readCancellationPayoutPlan } from "./cancellationPayoutPlan";
import { readDriverCancellationCompensation } from "./readDriverCancellationCompensation";
import type { CancellationCompensationRow } from "./cancellationCompensation";
import {
  BookingStatus,
  DisputeStatus,
  PaymentType,
  RefundStatus,
  RidePaymentStatus,
  RideStatus,
} from "@prisma/client";

export type LedgerSettlementType =
  | "CARD_PAYOUT"
  | "CASH_COLLECTED"
  | "CASH_PRESERVED"
  | "REFUND_ADJUSTED"
  | "UNKNOWN";

export type DriverBillingRow = {
  id: string;
  rideId: string;
  bookingId: string;
  createdAt: string;
  status: string;

  tipIncludedCents?: number;
  cardDeductedCents: number;
  cardFeeHold: boolean;
  rideProcessingCents?: number | null;
  rideProcessingStatus?: string | null;
  grossAmountCents: number;
  serviceFeeCents: number;
  netAmountCents: number;

  paymentType: "CARD" | "CASH" | "UNKNOWN";
  originalPaymentType: "CARD" | "CASH" | "UNKNOWN";

  settlementType: LedgerSettlementType;
  payoutEligible: boolean;
  exclusionReason: string | null;
  cardPaymentAttention:
  | "PENDING"
  | "REVIEW_REQUIRED"
  | null;

  refundIssued: boolean;
  refundAmountCents: number;
  refundIssuedAt: string | null;
  fallbackCardChargedAt: string | null;
  recordedFallbackCardAmountCents: number | null;

  originalGrossAmountCents: number;
  originalServiceFeeCents: number;
  originalNetAmountCents: number;

  driverDisputeFeeCents: number;
  netAfterDisputeFeeCents: number;

  payoutWeekKey: string;
  payoutWeekStart: string;
  payoutWeekEnd: string;

  ride: {
    id: string;
    departureTime: string | null;
    tripCompletedAt: string | null;
    originCity: string | null;
    destinationCity: string | null;
    status: string | null;
  } | null;
};

export type DriverPayoutWeek = {
  key: string;
  weekStart: string;
  weekEnd: string;
  label: string;

  payoutStatus: "PAID" | "PENDING" | "NONE";
  payoutId: string | null;
  payoutCreatedAt: string | null;
  payoutAmountCents: number;

  includedGrossAmountCents: number;
  includedServiceFeeCents: number;
  includedNetAmountCents: number;

  excludedGrossAmountCents: number;
  excludedServiceFeeCents: number;
  excludedNetAmountCents: number;

  includedRideCount: number;
  excludedRideCount: number;

  cardPayableGrossAmountCents: number;
  cardPayableServiceFeeCents: number;
  cardProcessingCents: number;
  cardPayableNetAmountCents: number;

  cashCollectedGrossAmountCents: number;
  cashCollectedServiceFeeCents: number;
  cashCollectedNetAmountCents: number;

  cashPreservedGrossAmountCents: number;
  cashPreservedServiceFeeCents: number;
  cashPreservedNetAmountCents: number;

  refundAdjustedGrossAmountCents: number;
  refundAdjustedServiceFeeCents: number;
  refundAdjustedNetAmountCents: number;

  driverDisputeFeeCents: number;
  netAfterDisputeFeeCents: number;

  cashRideServiceFeeOffsetCents: number;
  finalTransferAmountCents: number;
  cancellationProcessingCents: number;
  cancellationCompensationCents: number;
  cancellationCompensationRideIds: string[];
  payoutBlockedReason: string | null;

  rides: DriverBillingRow[];
};

export type DriverBillingView = {
  driver: {
    id: string;
    name: string | null;
    email: string;
    stripeConnectedAccountId: string | null;
    stripePayoutsEnabled: boolean;
    stripeChargesEnabled: boolean;
    stripeAccountReady: boolean;
    externalBankLast4: string | null;
    externalBankName: string | null;
  };
  payouts: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    provider: string;
    providerRef: string | null;
    payoutWeekKey: string | null;
    payoutWeekStart: string | null;
    payoutWeekEnd: string | null;
    cardPayableNetAmountCents: number;
    cashRideServiceFeeOffsetCents: number;
    driverDisputeFeeCents: number;
    createdAt: string;
  }[];
  serviceFees: {
    totalFeesCents: number;
    currency: string;
    rideCount: number;
  };
  earningsSummary: {
    grossAmountCents: number;
    serviceFeeCents: number;
    netAmountCents: number;
    pendingNetAmountCents: number;
    paidNetAmountCents: number;
    rideCount: number;
    bankPayoutEligibleNetAmountCents: number;
    excludedFromBankPayoutNetAmountCents: number;
    refundFeeChargedToDriverCents: number;
    netAfterDisputeFeeCents: number;
  };
  transactions: DriverBillingRow[];
  cancellationCompensation: CancellationCompensationRow[];
  weeklyPayouts: DriverPayoutWeek[];
  payoutView: {
    defaultWeekKey: string | null;
    lastPaidWeekKey: string | null;
    currentPendingWeekKey: string | null;
    weekOptions: {
      key: string;
      label: string;
      payoutStatus: "PAID" | "PENDING" | "NONE";
      payoutAmountCents: number;
      includedNetAmountCents: number;
      includedRideCount: number;
      excludedRideCount: number;
      finalTransferAmountCents: number;
      cashRideServiceFeeOffsetCents: number;
      driverDisputeFeeCents: number;
      netAfterDisputeFeeCents: number;
    }[];
  };
  membershipCharges: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    createdAt: string;
    paidAt: string | null;
    failedAt: string | null;
  }[];
};


function toIso(d: Date | null | undefined) {
  return d ? d.toISOString() : null;
}

function asNonNegativeCents(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v)
    ? Math.max(0, Math.round(v))
    : 0;
}

function computeDriverSplit(args: {
  fareAmountCents: number;
  recordedFeeCents?: number;
  tipAmountCents?: number;
}) {
  const fareAmountCents = asNonNegativeCents(args.fareAmountCents);
  const tipAmountCents = asNonNegativeCents(args.tipAmountCents);

  const grossAmountCents = fareAmountCents + tipAmountCents;

  // Platform fee applies to ride fare only. Tip passes through to driver.
  const serviceFeeCents = args.recordedFeeCents ?? legacyUsageFee(fareAmountCents);

  const netAmountCents = Math.max(
    0,
    fareAmountCents - serviceFeeCents + tipAmountCents
  );

  return { grossAmountCents, serviceFeeCents, netAmountCents };
}

function deriveDriverPaymentType(args: {
  paymentType: PaymentType | null | undefined;
}): "CARD" | "CASH" | "UNKNOWN" {
  if (args.paymentType === PaymentType.CARD) return "CARD";
  if (args.paymentType === PaymentType.CASH) return "CASH";
  return "UNKNOWN";
}

function isCashPreservedRefund(args: {
  originalPaymentType: PaymentType | null | undefined;
  paymentType: PaymentType | null | undefined;
  cashNotPaidAt?: Date | null;
  fallbackCardChargedAt?: Date | null;
  refundAmountCents?: number;
}) {
  return (
    args.originalPaymentType === PaymentType.CASH &&
    args.paymentType === PaymentType.CARD &&
    Boolean(args.cashNotPaidAt) &&
    Boolean(args.fallbackCardChargedAt) &&
    asNonNegativeCents(args.refundAmountCents) > 0
  );
}

function deriveSettlementType(args: {
  paymentType: "CARD" | "CASH" | "UNKNOWN";
  originalPaymentType: "CARD" | "CASH" | "UNKNOWN";
  cashPreservedRefund: boolean;
  refundIssued: boolean;
}): LedgerSettlementType {
  if (args.cashPreservedRefund) return "CASH_PRESERVED";

if (args.paymentType === "CASH") {
  return "CASH_COLLECTED";
}

  if (args.refundIssued) return "REFUND_ADJUSTED";
  if (args.paymentType === "CARD") return "CARD_PAYOUT";

  return "UNKNOWN";
}

function deriveExclusionReason(args: {
  payoutEligible: boolean;
  settlementType: LedgerSettlementType;
}) {
  if (args.payoutEligible) return null;

  if (args.settlementType === "CASH_COLLECTED") {
    return "Collected directly in cash";
  }

  if (args.settlementType === "CASH_PRESERVED") {
    return "Cash preserved, no bank payout";
  }

  if (args.settlementType === "REFUND_ADJUSTED") {
    return "Refund adjusted to zero or non-payable amount";
  }

  return "Not payout eligible";
}

function deriveTipAmountCents(payment: any): number {
  const tipStatus = String(payment?.tipStatus ?? "").toUpperCase();

  if (tipStatus !== "SUCCEEDED" && tipStatus !== "PENDING") {
    return 0;
  }

  return asNonNegativeCents(payment?.tipAmountCents);
}

function deriveFareAmountCents(args: {
  latestPayment: any;
  booking: any;
  rideEstimateCents: number;
  tipAmountCents: number;
}) {
  const { latestPayment, booking, rideEstimateCents, tipAmountCents } = args;

  const baseMinusDiscount = Math.max(
    0,
    asNonNegativeCents(latestPayment?.baseAmountCents ?? booking.baseAmountCents) -
      asNonNegativeCents(latestPayment?.discountCents)
  );

  if (baseMinusDiscount > 0) return baseMinusDiscount;

  const paymentFinalMinusTip = Math.max(
    0,
    asNonNegativeCents(latestPayment?.finalAmountCents) - tipAmountCents
  );

  if (paymentFinalMinusTip > 0) return paymentFinalMinusTip;

  const bookingFinalMinusTip = Math.max(
    0,
    asNonNegativeCents(booking.finalAmountCents) - tipAmountCents
  );

  if (bookingFinalMinusTip > 0) return bookingFinalMinusTip;

  return rideEstimateCents;
}

function computeRefundAdjustedSplit(args: {
  bands?: Band[];
  bookingFinalAmountCents: number;
  refundAmountCents: number;
  tipAmountCents: number;
}) {
  const adjustedGrossAfterRefundCents = Math.max(
    0,
    args.bookingFinalAmountCents - args.refundAmountCents
  );

  const adjustedTipAmountCents =
    adjustedGrossAfterRefundCents >= args.tipAmountCents
      ? args.tipAmountCents
      : 0;

  const adjustedFareAmountCents = Math.max(
    0,
    adjustedGrossAfterRefundCents - adjustedTipAmountCents
  );

  return computeDriverSplit({
    recordedFeeCents: args.bands ? feeFor(args.bands, adjustedFareAmountCents) : undefined,
    fareAmountCents: adjustedFareAmountCents,
    tipAmountCents: adjustedTipAmountCents,
  });
}

function startOfWeekMonday(date: Date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);

  const day = d.getDay();
  const diffToMonday = (day + 6) % 7;

  d.setDate(d.getDate() - diffToMonday);
  return d;
}

function endOfWeekSunday(date: Date) {
  const start = startOfWeekMonday(date);
  const end = new Date(start);

  end.setDate(end.getDate() + 6);
  end.setHours(23, 59, 59, 999);

  return end;
}

function formatWeekKey(start: Date) {
  const y = start.getFullYear();
  const m = String(start.getMonth() + 1).padStart(2, "0");
  const d = String(start.getDate()).padStart(2, "0");

  return `${y}-${m}-${d}`;
}

function formatWeekLabel(start: Date, end: Date) {
  const startLabel = start.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  const endLabel = end.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return `${startLabel} – ${endLabel}`;
}

function getWeekMeta(date: Date) {
  const weekStart = startOfWeekMonday(date);
  const weekEnd = endOfWeekSunday(date);

  return {
    weekStart,
    weekEnd,
    weekKey: formatWeekKey(weekStart),
    label: formatWeekLabel(weekStart, weekEnd),
  };
}

const PAYOUT_TIME_ZONE = "America/Los_Angeles";

const PAYOUT_COMPLETION_CUTOVER = Date.parse(
  "2026-12-07T08:00:00.000Z"
);

function usesCompletionPayoutWeek(
  value: Date | string | null | undefined
): boolean {
  if (!value) return false;

  const timestamp =
    value instanceof Date
      ? value.getTime()
      : Date.parse(value);

  return (
    Number.isFinite(timestamp) &&
    timestamp >= PAYOUT_COMPLETION_CUTOVER
  );
}

function pacificMondayMidnight(calendarDate: Date): Date {
  const noonUtc = new Date(calendarDate.getTime());

  noonUtc.setUTCHours(12, 0, 0, 0);

  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PAYOUT_TIME_ZONE,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(noonUtc);

  const localHour = Number(
    parts.find((part) => part.type === "hour")?.value
  );

  return new Date(
    noonUtc.getTime() - localHour * 60 * 60 * 1000
  );
}

function formatPacificWeekLabel(
  start: Date,
  end: Date
): string {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: PAYOUT_TIME_ZONE,
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return `${formatter.format(start)} – ${formatter.format(end)}`;
}

function getPacificWeekMeta(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PAYOUT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);

  const monday = new Date(
    Date.UTC(
      get("year"),
      get("month") - 1,
      get("day")
    )
  );

  monday.setUTCDate(
    monday.getUTCDate() -
      ((monday.getUTCDay() + 6) % 7)
  );

  const nextMonday = new Date(monday.getTime());

  nextMonday.setUTCDate(
    nextMonday.getUTCDate() + 7
  );

  const weekStart = pacificMondayMidnight(monday);

  const weekEnd = new Date(
    pacificMondayMidnight(nextMonday).getTime() - 1
  );

  return {
    weekStart,
    weekEnd,
    weekKey: monday.toISOString().slice(0, 10),
    label: formatPacificWeekLabel(weekStart, weekEnd),
  };
}

function emptyWeekTotals(args: {
  key: string;
  weekStart: string;
  weekEnd: string;
  label: string;
}): DriverPayoutWeek {
  return {
    key: args.key,
    weekStart: args.weekStart,
    weekEnd: args.weekEnd,
    label: args.label,

    payoutStatus: "NONE",
    payoutId: null,
    payoutCreatedAt: null,
    payoutAmountCents: 0,

    includedGrossAmountCents: 0,
    includedServiceFeeCents: 0,
    includedNetAmountCents: 0,

    excludedGrossAmountCents: 0,
    excludedServiceFeeCents: 0,
    excludedNetAmountCents: 0,

    includedRideCount: 0,
    excludedRideCount: 0,

    cardPayableGrossAmountCents: 0,
    cardPayableServiceFeeCents: 0,
    cardProcessingCents: 0,
    cardPayableNetAmountCents: 0,

    cashCollectedGrossAmountCents: 0,
    cashCollectedServiceFeeCents: 0,
    cashCollectedNetAmountCents: 0,

    cashPreservedGrossAmountCents: 0,
    cashPreservedServiceFeeCents: 0,
    cashPreservedNetAmountCents: 0,

    refundAdjustedGrossAmountCents: 0,
    refundAdjustedServiceFeeCents: 0,
    refundAdjustedNetAmountCents: 0,

    driverDisputeFeeCents: 0,
    netAfterDisputeFeeCents: 0,

    cashRideServiceFeeOffsetCents: 0,
    finalTransferAmountCents: 0,
    cancellationProcessingCents: 0,
    cancellationCompensationCents: 0,
    cancellationCompensationRideIds: [],
    payoutBlockedReason: null,

    rides: [],
  };
}

export async function buildDriverPayoutView(
  userId: string,
  db: Prisma.TransactionClient = prisma
): Promise<DriverBillingView> {
  const driver = await db.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      stripeConnectedAccountId: true,
      stripePayoutsEnabled: true,
      stripeChargesEnabled: true,
      stripeAccountReady: true,
      externalBankLast4: true,
      externalBankName: true,
    },
  });

  if (!driver || driver.role !== "DRIVER") {
    throw new Error("Driver not found");
  }

  const allPayouts = await db.payout.findMany({
    where: { driverId: userId },
    orderBy: [{ payoutWeekStart: "desc" }, { createdAt: "desc" }],
    select: {
      id: true,
      amountCents: true,
      currency: true,
      status: true,
      provider: true,
      providerRef: true,
      payoutWeekKey: true,
      payoutWeekStart: true,
      payoutWeekEnd: true,
      cardPayableNetAmountCents: true,
      cashRideServiceFeeOffsetCents: true,
      driverDisputeFeeCents: true,
      createdAt: true,
    },
  });

  const payouts = allPayouts.slice(0, 100);
  const cancellationCompensation = await readDriverCancellationCompensation(userId, db);
  const cancellationPlan = await readCancellationPayoutPlan(db, userId, cancellationCompensation);

  const bookings = await db.booking.findMany({
    where: {
      status: { in: [BookingStatus.ACCEPTED, BookingStatus.COMPLETED] },
      ride: {
        driverId: userId,
        status: RideStatus.COMPLETED,
      },
    },
    orderBy: [{ rideId: "asc" }, { updatedAt: "desc" }],
    select: {
      id: true,
      rideId: true,
      riderId: true,
      createdAt: true,
      updatedAt: true,
      paymentType: true,
      originalPaymentType: true,
      cashNotPaidAt: true,
      fallbackCardChargedAt: true,
      stripePaymentIntentId: true,
      stripePaymentIntentStatus: true,
      baseAmountCents: true,
      finalAmountCents: true,
      currency: true,
      ride: {
        select: {
          id: true,
          departureTime: true,
          tripCompletedAt: true,
          usagePolicy: true,
          deductCardFee: true,
          usageFeeCents: true,
          usageFareCents: true,
          originCity: true,
          destinationCity: true,
          status: true,
          totalPriceCents: true,
        },
      },
    },
  });

  const latestBookingByRideId = new Map<string, any>();

  for (const booking of bookings) {
    if (!latestBookingByRideId.has(booking.rideId)) {
      latestBookingByRideId.set(booking.rideId, booking);
    }
  }

  const uniqueBookings = Array.from(latestBookingByRideId.values());
  const versionIds = new Set<string>();
  for (const b of uniqueBookings) {
    const policy = b.ride?.usagePolicy;
    if (policy?.startsWith("bands:")) versionIds.add(policy.slice(6));
  }
  const schedules = new Map<string, Band[]>();
  if (versionIds.size) {
    const versions = await db.usageFeeVersion.findMany({
      where: { id: { in: Array.from(versionIds) } }, select: { id: true, bands: true },
    });
    for (const v of versions) schedules.set("bands:" + v.id, parseBands(v.bands));
  }
  const rideIds = uniqueBookings.map((booking) => booking.rideId);

  const ridePayments = rideIds.length
    ? await db.ridePayment.findMany({
        where: {
          rideId: { in: rideIds },
          OR: [
            { status: { in: [
              RidePaymentStatus.AUTHORIZED,
              RidePaymentStatus.PENDING,
              RidePaymentStatus.SUCCEEDED,
            ] } },
            { paymentType: PaymentType.CARD },
          ],
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          rideId: true,
          riderId: true,
          status: true,
          paymentType: true,
          provider: true,
          currency: true,
          amountCents: true,
          capturedAt: true,
          stripePaymentIntentId: true,
          stripeChargeId: true,
          baseAmountCents: true,
          discountCents: true,
          finalAmountCents: true,
          cardFeeState: true,
          cardFeeCents: true,
          cardFeeVerifiedAt: true,
          cardBalanceTxnId: true,
          tipAmountCents: true,
          tipPercent: true,
          tipStatus: true,
          tipEligibleUntil: true,
          refunds: {
            select: {
              status: true,
              provider: true,
              providerRef: true,
              currency: true,
              amountCents: true,
              processorFeeLostCents: true,
            },
          },
        },
      })
    : [];

  const latestPaymentByRideId = new Map<string, any>();

  for (const payment of ridePayments) {
    if (payment.status !== RidePaymentStatus.AUTHORIZED &&
        payment.status !== RidePaymentStatus.PENDING &&
        payment.status !== RidePaymentStatus.SUCCEEDED) continue;
    if (!latestPaymentByRideId.has(payment.rideId)) {
      latestPaymentByRideId.set(payment.rideId, payment);
    }
  }

  const disputes = rideIds.length
    ? await db.dispute.findMany({
        where: {
          driverId: userId,
          rideId: { in: rideIds },
          status: DisputeStatus.RESOLVED_RIDER,
          refundIssued: true,
        },
        orderBy: { refundIssuedAt: "desc" },
        select: {
          id: true,
          rideId: true,
          bookingId: true,
          riderId: true,
          ridePaymentId: true,
          refundAmountCents: true,
          refundIssuedAt: true,
        },
      })
    : [];

  const blockingFallbackDisputes = rideIds.length
    ? await db.dispute.findMany({
        where: {
          driverId: userId,
          rideId: { in: rideIds },
          OR: [
            {
              status: {
                not: DisputeStatus.RESOLVED_DRIVER,
              },
            },
            {
              refundIssued: true,
            },
          ],
        },
        select: {
          rideId: true,
        },
      })
    : [];

  const blockedFallbackRideIds = new Set(
    blockingFallbackDisputes.map((d) => d.rideId)
  );

  const ridePaymentIds = disputes
    .map((d) => d.ridePaymentId)
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0);

  const refunds = ridePaymentIds.length
    ? await db.refund.findMany({
        where: {
          ridePaymentId: { in: ridePaymentIds },
          status: RefundStatus.SUCCEEDED,
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          ridePaymentId: true,
          processorFeeLostCents: true,
          amountCents: true,
          createdAt: true,
        },
      })
    : [];

  const refundFeeLostByRidePaymentId = new Map<string, number>();

  for (const refund of refunds) {
    if (!refundFeeLostByRidePaymentId.has(refund.ridePaymentId)) {
      refundFeeLostByRidePaymentId.set(
        refund.ridePaymentId,
        asNonNegativeCents(refund.processorFeeLostCents)
      );
    }
  }

  const disputeByRideId = new Map<
    string,
    {
      bookingId: string;
      riderId: string;
      refundAmountCents: number;
      refundIssuedAt: Date | null;
      ridePaymentId: string | null;
      processorFeeLostCents: number;
    }
  >();

  for (const dispute of disputes) {
    if (!disputeByRideId.has(dispute.rideId)) {
      const ridePaymentId =
        typeof dispute.ridePaymentId === "string" && dispute.ridePaymentId.trim()
          ? dispute.ridePaymentId
          : null;

      disputeByRideId.set(dispute.rideId, {
        bookingId: dispute.bookingId,
        riderId: dispute.riderId,
        refundAmountCents: asNonNegativeCents(dispute.refundAmountCents),
        refundIssuedAt: dispute.refundIssuedAt ?? null,
        ridePaymentId,
        processorFeeLostCents: ridePaymentId
          ? asNonNegativeCents(
              refundFeeLostByRidePaymentId.get(ridePaymentId) ?? 0
            )
          : 0,
      });
    }
  }

  const allTransactions: DriverBillingRow[] = [];
  const paymentAttentionNow = Date.now();

  for (const booking of uniqueBookings) {
    const ride = booking.ride;
    if (!ride?.departureTime) continue;

    const isFallbackSettlement =
      Boolean(booking.cashNotPaidAt) ||
      Boolean(booking.fallbackCardChargedAt) ||
      (
        booking.originalPaymentType === PaymentType.CASH &&
        booking.paymentType === PaymentType.CARD
      );

    const fallbackPayments = isFallbackSettlement
      ? ridePayments.filter(
          (payment) =>
            payment.rideId === booking.rideId &&
            Boolean(booking.riderId) &&
            payment.riderId === booking.riderId &&
            payment.paymentType === PaymentType.CARD &&
            Boolean(booking.stripePaymentIntentId) &&
            payment.stripePaymentIntentId ===
              booking.stripePaymentIntentId
        )
      : [];

    const fallbackPayment =
      fallbackPayments.length === 1
        ? fallbackPayments[0]
        : undefined;

    const dispute = disputeByRideId.get(booking.rideId);
    const recordedRefundAmountCents = asNonNegativeCents(dispute?.refundAmountCents);

    const hasCompetingFallbackCardPayment =
      isFallbackSettlement && ridePayments.some((payment) =>
        payment.rideId === booking.rideId &&
        payment.paymentType === PaymentType.CARD &&
        payment.id !== fallbackPayment?.id &&
        (Boolean(payment.stripePaymentIntentId) ||
          Boolean(payment.capturedAt) ||
          payment.status === RidePaymentStatus.SUCCEEDED ||
          payment.status === RidePaymentStatus.AUTHORIZED ||
          payment.status === RidePaymentStatus.PENDING)
      );

    const hasRecordedFallbackCapture =
      booking.originalPaymentType === PaymentType.CASH &&
      booking.paymentType === PaymentType.CARD &&
      Boolean(booking.cashNotPaidAt) &&
      Boolean(booking.fallbackCardChargedAt) &&
      booking.stripePaymentIntentStatus === "succeeded" &&
      fallbackPayment?.provider === "STRIPE" &&
      (fallbackPayment.status === RidePaymentStatus.SUCCEEDED ||
        fallbackPayment.status === RidePaymentStatus.REFUNDED) &&
      Boolean(fallbackPayment.capturedAt) &&
      Boolean(fallbackPayment.stripeChargeId) &&
      asNonNegativeCents(booking.finalAmountCents) > 0 &&
      fallbackPayment.amountCents === booking.finalAmountCents &&
      fallbackPayment.finalAmountCents === booking.finalAmountCents &&
      fallbackPayment.currency.toUpperCase() === (booking.currency ?? "USD").toUpperCase() &&
      !hasCompetingFallbackCardPayment;

    const recordedFallbackCardAmountCents = hasRecordedFallbackCapture
      ? asNonNegativeCents(fallbackPayment?.finalAmountCents)
      : null;

    const originalCashPayments = isFallbackSettlement
      ? ridePayments.filter((payment) =>
          payment.rideId === booking.rideId &&
          payment.riderId === booking.riderId &&
          payment.paymentType === PaymentType.CASH &&
          payment.provider === "CASH" &&
          payment.status === RidePaymentStatus.SUCCEEDED &&
          asNonNegativeCents(payment.amountCents) > 0 &&
          payment.finalAmountCents === payment.amountCents &&
          payment.baseAmountCents === booking.baseAmountCents &&
          payment.currency.toUpperCase() === (booking.currency ?? "USD").toUpperCase() &&
          !payment.stripePaymentIntentId && !payment.stripeChargeId &&
          payment.refunds.length === 0
        )
      : [];

    const fallbackRefund = fallbackPayment?.refunds[0];
    const cashPreservedRefund = Boolean(
      isCashPreservedRefund({
        originalPaymentType: booking.originalPaymentType,
        paymentType: booking.paymentType,
        cashNotPaidAt: booking.cashNotPaidAt,
        fallbackCardChargedAt: booking.fallbackCardChargedAt,
        refundAmountCents: recordedRefundAmountCents,
      }) &&
      recordedFallbackCardAmountCents !== null &&
      recordedRefundAmountCents === recordedFallbackCardAmountCents &&
      originalCashPayments.length === 1 &&
      ridePayments.filter((payment) => payment.rideId === booking.rideId &&
        payment.paymentType === PaymentType.CASH).length === 1 &&
      dispute?.bookingId === booking.id &&
      dispute?.riderId === booking.riderId &&
      dispute?.ridePaymentId === fallbackPayment?.id &&
      disputes.filter((d) => d.rideId === booking.rideId).length === 1 &&
      blockingFallbackDisputes.filter((d) => d.rideId === booking.rideId).length === 1 &&
      fallbackPayment?.refunds.length === 1 &&
      fallbackRefund?.status === RefundStatus.SUCCEEDED &&
      fallbackRefund.provider === "STRIPE" &&
      Boolean(fallbackRefund.providerRef?.startsWith("re_")) &&
      fallbackRefund.currency.toUpperCase() === (booking.currency ?? "USD").toUpperCase() &&
      fallbackRefund.amountCents === recordedRefundAmountCents
    );

    const latestPayment = cashPreservedRefund
      ? originalCashPayments[0]
      : isFallbackSettlement
        ? fallbackPayment ?? latestPaymentByRideId.get(booking.rideId)
        : latestPaymentByRideId.get(booking.rideId);
    const rideEstimateCents = asNonNegativeCents(ride.totalPriceCents);
    const tipAmountCents = deriveTipAmountCents(latestPayment);
    const fareAmountCents = deriveFareAmountCents({
      latestPayment, booking, rideEstimateCents, tipAmountCents,
    });
    const bookingFinalAmountCents = fareAmountCents + tipAmountCents;
    const refundAmountCents = Math.min(recordedRefundAmountCents, bookingFinalAmountCents);
    const refundIssued = recordedRefundAmountCents > 0;

    const bands = schedules.get(ride.usagePolicy);
    if (ride.usagePolicy?.startsWith("bands:") &&
        (!bands || ride.usageFeeCents !== feeFor(bands, ride.usageFareCents))) {
      throw Error("Saved pricing requires review for ride " + booking.rideId);
    }
    const originalSplit = computeDriverSplit({
      recordedFeeCents: ride.usageFareCents === fareAmountCents ? ride.usageFeeCents ?? undefined
        : bands ? feeFor(bands, fareAmountCents) : undefined,
      fareAmountCents,
      tipAmountCents,
    });

    let displayGrossAmountCents = originalSplit.grossAmountCents;
    let displayServiceFeeCents = originalSplit.serviceFeeCents;
    let displayNetAmountCents = originalSplit.netAmountCents;

    if (cashPreservedRefund) {
      displayGrossAmountCents = originalSplit.grossAmountCents;
      displayServiceFeeCents = originalSplit.serviceFeeCents;
      displayNetAmountCents = originalSplit.netAmountCents;
    } else if (refundIssued && !isFallbackSettlement) {
      const adjustedSplit = computeRefundAdjustedSplit({
        bands,
        bookingFinalAmountCents,
        refundAmountCents,
        tipAmountCents,
      });

      displayGrossAmountCents = adjustedSplit.grossAmountCents;
      displayServiceFeeCents = adjustedSplit.serviceFeeCents;
      displayNetAmountCents = adjustedSplit.netAmountCents;
    }

    const paymentType = deriveDriverPaymentType({
      paymentType: booking.paymentType,
    });

    const originalPaymentType = deriveDriverPaymentType({
      paymentType: booking.originalPaymentType,
    });

    const settlementType: LedgerSettlementType =
      isFallbackSettlement && !cashPreservedRefund &&
      (paymentType !== "CARD" || refundIssued)
        ? "UNKNOWN"
        : deriveSettlementType({ paymentType, originalPaymentType, cashPreservedRefund, refundIssued });

    const hasConfirmedCardCapture =
      latestPayment?.riderId === booking.riderId &&
      latestPayment?.paymentType === PaymentType.CARD &&
      latestPayment?.status === RidePaymentStatus.SUCCEEDED &&
      Boolean(latestPayment?.capturedAt) &&
      Boolean(latestPayment?.stripePaymentIntentId);

    const hasVerifiedFallbackCapture =
      hasRecordedFallbackCapture &&
      fallbackPayment?.status === RidePaymentStatus.SUCCEEDED;

    let fallbackReviewReason: string | null = null;

    if (isFallbackSettlement && !cashPreservedRefund) {
      if (refundIssued) {
        fallbackReviewReason = "Fallback refund or cash settlement requires reconciliation";
      } else if (!hasVerifiedFallbackCapture) {
        fallbackReviewReason =
          "Fallback card payment requires reconciliation";
      } else if (blockedFallbackRideIds.has(booking.rideId)) {
        fallbackReviewReason =
          "Fallback dispute requires resolution or reconciliation";
      } else if ((fallbackPayment?.refunds.length ?? 0) > 0) {
        fallbackReviewReason =
          "Fallback refund requires reconciliation";
      }
    }

    const ordinaryCard = paymentType === "CARD" && !refundIssued && !isFallbackSettlement;
    const verifiedCost = ordinaryCard && hasConfirmedCardCapture &&
      latestPayment?.cardFeeState === "VERIFIED" && latestPayment.cardFeeVerifiedAt &&
      latestPayment.cardBalanceTxnId && Number.isSafeInteger(latestPayment.cardFeeCents) &&
      latestPayment.cardFeeCents >= 0 && latestPayment.finalAmountCents === displayGrossAmountCents;
    const chargeDriver = ordinaryCard && ride.deductCardFee === true;
    const deduction = cardDeduction(chargeDriver,
      Boolean(verifiedCost && latestPayment.provider === "STRIPE" &&
        ride.usageFareCents === fareAmountCents && !latestPayment.refunds?.length),
      latestPayment?.cardFeeCents, displayNetAmountCents);
    const cardFeeHold = deduction.hold && Boolean(hasConfirmedCardCapture || latestPayment?.capturedAt);
    displayNetAmountCents = deduction.net;
    const rideProcessingStatus = cardFeeHold
      ? latestPayment?.cardFeeState === "PENDING" ? "Fee pending" : "Fee review"
      : !ordinaryCard ? null : verifiedCost ? "Verified"
      : latestPayment?.cardFeeState === "PENDING" ? "Pending"
      : latestPayment?.cardFeeState ? "Review" : "Not recorded";

    const payoutEligible =
      !cardFeeHold && settlementType === "CARD_PAYOUT" &&
      hasConfirmedCardCapture &&
      !fallbackReviewReason &&
      asNonNegativeCents(displayNetAmountCents) > 0;

    const exclusionReason =
      (cardFeeHold ? "Stripe fee awaiting verification or review" : null) ??
      fallbackReviewReason ??
      (
        settlementType === "CARD_PAYOUT" &&
        !hasConfirmedCardCapture
          ? "Card payment capture not confirmed"
          : deriveExclusionReason({
              payoutEligible,
              settlementType,
            })
      );

      // Presentation only. Does not change payout eligibility.
      const tipDeadlineMs =
        latestPayment?.tipEligibleUntil instanceof Date
          ? latestPayment.tipEligibleUntil.getTime()
          : NaN;

      const isWithinNormalPaymentWindow =
        !isFallbackSettlement &&
        latestPayment?.riderId === booking.riderId &&
        latestPayment?.paymentType === PaymentType.CARD &&
        latestPayment?.provider === "STRIPE" &&
        Boolean(latestPayment?.stripePaymentIntentId) &&
        !latestPayment?.capturedAt &&
        !latestPayment?.refunds?.length &&
        (
          latestPayment?.status === RidePaymentStatus.AUTHORIZED ||
          latestPayment?.status === RidePaymentStatus.PENDING
        ) &&
        ["ELIGIBLE", "PENDING", "SKIPPED"].includes(
          String(latestPayment?.tipStatus ?? "")
        ) &&
        Number.isFinite(tipDeadlineMs) &&
        tipDeadlineMs > paymentAttentionNow;

      const cardPaymentAttention:
        DriverBillingRow["cardPaymentAttention"] =
          settlementType === "CARD_PAYOUT" &&
          !hasConfirmedCardCapture
            ? isWithinNormalPaymentWindow
              ? "PENDING"
              : "REVIEW_REQUIRED"
            : null;

    const driverDisputeFeeCents =
      settlementType === "CASH_PRESERVED" && refundIssued
        ? asNonNegativeCents(fallbackRefund?.processorFeeLostCents)
        : 0;

    const netAfterDisputeFeeCents = Math.max(
      0,
      displayNetAmountCents - driverDisputeFeeCents
    );

    const weekMeta =
      ride.tripCompletedAt &&
      usesCompletionPayoutWeek(ride.tripCompletedAt)
        ? getPacificWeekMeta(ride.tripCompletedAt)
        : getWeekMeta(ride.departureTime);

    // Mirror computeRefundAdjustedSplit when a refund reduces the displayed gross.
    const tipIncludedCents = displayGrossAmountCents >= tipAmountCents ? tipAmountCents : 0;
    allTransactions.push({
      tipIncludedCents,
      cardDeductedCents: deduction.cents,
      cardFeeHold,
      rideProcessingCents: verifiedCost ? latestPayment.cardFeeCents : null,
      rideProcessingStatus,
      id: booking.id,
      bookingId: booking.id,
      rideId: booking.rideId,
      createdAt: booking.createdAt.toISOString(),
      status: refundIssued ? "REFUNDED" : String(ride.status).toUpperCase(),

      grossAmountCents: displayGrossAmountCents,
      serviceFeeCents: displayServiceFeeCents,
      netAmountCents: displayNetAmountCents,

      originalGrossAmountCents: originalSplit.grossAmountCents,
      originalServiceFeeCents: originalSplit.serviceFeeCents,
      originalNetAmountCents: originalSplit.netAmountCents,

      driverDisputeFeeCents,
      netAfterDisputeFeeCents,

      refundIssued,
      refundAmountCents: recordedRefundAmountCents,
      refundIssuedAt: toIso(dispute?.refundIssuedAt),
      fallbackCardChargedAt: toIso(
        booking.fallbackCardChargedAt
      ),

      recordedFallbackCardAmountCents,

      paymentType,
      originalPaymentType,

      settlementType,
      payoutEligible,
      exclusionReason,
      cardPaymentAttention,

      payoutWeekKey: weekMeta.weekKey,
      payoutWeekStart: weekMeta.weekStart.toISOString(),
      payoutWeekEnd: weekMeta.weekEnd.toISOString(),

      ride: {
        id: ride.id,
        departureTime: toIso(ride.departureTime),
        tripCompletedAt: toIso(ride.tripCompletedAt),
        originCity: ride.originCity ?? null,
        destinationCity: ride.destinationCity ?? null,
        status: ride.status ? String(ride.status) : null,
      },
    });
  }

  allTransactions.sort((a, b) => {
    const aTime = new Date(
      a.ride?.tripCompletedAt ??
      a.ride?.departureTime ??
      a.createdAt
    ).getTime();

    const bTime = new Date(
      b.ride?.tripCompletedAt ??
      b.ride?.departureTime ??
      b.createdAt
    ).getTime();

    return bTime - aTime;
  });

  const grossAmountCents = allTransactions.reduce(
    (sum, tx) => sum + tx.grossAmountCents,
    0
  );

  const serviceFeeCents = allTransactions.reduce(
    (sum, tx) => sum + tx.serviceFeeCents,
    0
  );

  const netAmountCents = allTransactions.reduce(
    (sum, tx) => sum + tx.netAmountCents,
    0
  );

  const refundFeeChargedToDriverCents = allTransactions.reduce(
    (sum, tx) => sum + tx.driverDisputeFeeCents,
    0
  );

  const netAfterDisputeFeeCents = allTransactions.reduce(
    (sum, tx) => sum + tx.netAfterDisputeFeeCents,
    0
  );

  const bankPayoutEligibleNetAmountCents = allTransactions
    .filter((tx) => tx.payoutEligible)
    .reduce((sum, tx) => sum + tx.netAmountCents, 0);

  const excludedFromBankPayoutNetAmountCents = allTransactions
    .filter((tx) => !tx.payoutEligible)
    .reduce((sum, tx) => sum + tx.netAmountCents, 0);

  const paidPayoutAmountCents = payouts
    .filter((payout) => String(payout.status).toUpperCase() === "PAID")
    .reduce((sum, payout) => sum + payout.amountCents, 0);

  const pendingNetAmountCents = Math.max(
    0,
    bankPayoutEligibleNetAmountCents - paidPayoutAmountCents +
      payouts.filter(p => String(p.status) === "PAID").reduce((sum, p) => sum + Math.min(p.amountCents,
        cancellationPlan.allocations.filter(a => a.payoutId === p.id).reduce((n, a) => n + a.netAmountCents, 0)), 0)
  );

  const weeklyMap = new Map<string, DriverPayoutWeek>();

  for (const tx of allTransactions) {
    if (!weeklyMap.has(tx.payoutWeekKey)) {
      weeklyMap.set(
        tx.payoutWeekKey,
        emptyWeekTotals({
          key: tx.payoutWeekKey,
          weekStart: tx.payoutWeekStart,
          weekEnd: tx.payoutWeekEnd,
          label: usesCompletionPayoutWeek(
            tx.ride?.tripCompletedAt
          )
            ? formatPacificWeekLabel(
                new Date(tx.payoutWeekStart),
                new Date(tx.payoutWeekEnd)
              )
            : formatWeekLabel(
                new Date(tx.payoutWeekStart),
                new Date(tx.payoutWeekEnd)
              ),
        })
      );
    }

    const week = weeklyMap.get(tx.payoutWeekKey)!;
    week.rides.push(tx);

    if (tx.payoutEligible) {
      week.includedGrossAmountCents += tx.grossAmountCents;
      week.includedServiceFeeCents += tx.serviceFeeCents;
      week.includedNetAmountCents += tx.netAmountCents;
      week.includedRideCount += 1;
    } else {
      week.excludedGrossAmountCents += tx.grossAmountCents;
      week.excludedServiceFeeCents += tx.serviceFeeCents;
      week.excludedNetAmountCents += tx.netAmountCents;
      week.excludedRideCount += 1;
    }

    switch (tx.settlementType) {
      case "CARD_PAYOUT":
        if (tx.payoutEligible) {
          week.cardPayableGrossAmountCents += tx.grossAmountCents;
          week.cardPayableServiceFeeCents += tx.serviceFeeCents;
          week.cardProcessingCents += tx.cardDeductedCents;
          week.cardPayableNetAmountCents += tx.netAmountCents;
        }
        break;

      case "CASH_COLLECTED":
        week.cashCollectedGrossAmountCents += tx.grossAmountCents;
        week.cashCollectedServiceFeeCents += tx.serviceFeeCents;
        week.cashCollectedNetAmountCents += tx.netAmountCents;
        break;

      case "CASH_PRESERVED":
        week.cashPreservedGrossAmountCents += tx.grossAmountCents;
        week.cashPreservedServiceFeeCents += tx.serviceFeeCents;
        week.cashPreservedNetAmountCents += tx.netAmountCents;
        break;

      case "REFUND_ADJUSTED":
        week.refundAdjustedGrossAmountCents += tx.grossAmountCents;
        week.refundAdjustedServiceFeeCents += tx.serviceFeeCents;
        week.refundAdjustedNetAmountCents += tx.netAmountCents;
        break;

      default:
        break;
    }

    week.driverDisputeFeeCents += tx.driverDisputeFeeCents;
    week.netAfterDisputeFeeCents += tx.netAfterDisputeFeeCents;
  }

  const payoutsByWeekKey = new Map<
    string,
    {
      id: string;
      status: "PAID" | "PENDING" | "NONE";
      amountCents: number;
      createdAt: string | null;
    }
  >();

  for (const payout of allPayouts) {
    const key =
      typeof payout.payoutWeekKey === "string" ? payout.payoutWeekKey.trim() : "";

    if (!key || payoutsByWeekKey.has(key)) continue;

    const statusUpper = String(payout.status).toUpperCase();

    const mappedStatus: "PAID" | "PENDING" | "NONE" =
      statusUpper === "PAID"
        ? "PAID"
        : statusUpper === "PENDING"
          ? "PENDING"
          : "NONE";

    payoutsByWeekKey.set(key, {
      id: payout.id,
      status: mappedStatus,
      amountCents: payout.amountCents,
      createdAt: payout.createdAt.toISOString(),
    });
  }

    // Always include the current Pacific Time payout week,
    // even when the driver has no completed rides this week.
    const currentWeekMeta = getPacificWeekMeta(new Date());

    if (!weeklyMap.has(currentWeekMeta.weekKey)) {
      weeklyMap.set(
        currentWeekMeta.weekKey,
        emptyWeekTotals({
          key: currentWeekMeta.weekKey,
          weekStart: currentWeekMeta.weekStart.toISOString(),
          weekEnd: currentWeekMeta.weekEnd.toISOString(),
          label: currentWeekMeta.label,
        })
      );
    }

  // Existing payout records freeze their cancellation allocation. New fees use
  // the first week with no saved payout, based on verified reconciliation date.
  for (const a of cancellationPlan.allocations) {
    if (a.payout.driverId !== userId || !a.payout.payoutWeekKey || !a.payout.payoutWeekStart || !a.payout.payoutWeekEnd) continue;
    const key = a.payout.payoutWeekKey;
    if (!weeklyMap.has(key)) weeklyMap.set(key, emptyWeekTotals({ key,
      weekStart: a.payout.payoutWeekStart.toISOString(), weekEnd: a.payout.payoutWeekEnd.toISOString(),
      label: formatPacificWeekLabel(a.payout.payoutWeekStart, a.payout.payoutWeekEnd) }));
    const week = weeklyMap.get(key)!;
    week.cancellationProcessingCents += a.processorFeeCents;
    week.cancellationCompensationCents += a.netAmountCents;
    week.cancellationCompensationRideIds.push(a.fee.rideId);
  }
  if (cancellationPayoutEnabled() && !cancellationPlan.blockedReason) {
    for (const r of cancellationPlan.unallocated) {
      const at = new Date(r.reconciledAt!);
      if (!Number.isFinite(at.getTime()) || at > new Date()) continue;
      let meta = getPacificWeekMeta(at);
      // Never mutate a saved payout, including a pending or failed one.
      while (payoutsByWeekKey.has(meta.weekKey)) meta = getPacificWeekMeta(new Date(meta.weekEnd.getTime() + 1));
      if (!weeklyMap.has(meta.weekKey)) weeklyMap.set(meta.weekKey, emptyWeekTotals({ key: meta.weekKey,
        weekStart: meta.weekStart.toISOString(), weekEnd: meta.weekEnd.toISOString(), label: meta.label }));
      const week = weeklyMap.get(meta.weekKey)!;
      week.cancellationProcessingCents += r.processorFeeCents!;
      week.cancellationCompensationCents += r.netAmountCents!;
      week.cancellationCompensationRideIds.push(r.rideId);
      r.payoutWeekKey = meta.weekKey;
    }
  }

  const weeklyPayouts = Array.from(weeklyMap.values())
    .map((week) => {
      week.cashRideServiceFeeOffsetCents =
        week.cashCollectedServiceFeeCents + week.cashPreservedServiceFeeCents;

      week.finalTransferAmountCents = Math.max(
        0,
        week.cardPayableNetAmountCents + week.cancellationCompensationCents -
          week.cashRideServiceFeeOffsetCents -
          week.driverDisputeFeeCents
      );

      week.payoutBlockedReason = (week.rides.some(r => r.cardFeeHold)
        ? "Payout held until captured CARD processing costs are reconciled." : null) ?? cancellationPlan.blockedReason ??
        (week.cancellationCompensationCents > 0 && !cancellationPayoutEnabled() ? "Cancellation payout integration is disabled." : null) ??
        (week.cancellationCompensationCents > 0 && new Date(week.weekStart) > new Date() ? "Cancellation payout week has not started." : null) ??
        (week.cancellationCompensationRideIds.length > 20 ? "Large cancellation allocation requires manual review." : null);
      const savedPayout = payoutsByWeekKey.get(week.key);

      if (savedPayout) {
        week.payoutId = savedPayout.id;
        week.payoutStatus = savedPayout.status;
        week.payoutAmountCents = savedPayout.amountCents;
        week.payoutCreatedAt = savedPayout.createdAt;
      } else {
        week.payoutAmountCents = week.finalTransferAmountCents;
      }

      return week;
    })
    .sort((a, b) => {
      return new Date(b.weekStart).getTime() - new Date(a.weekStart).getTime();
    });

  const lastPaidWeek =
    weeklyPayouts.find((week) => week.payoutStatus === "PAID") ?? null;

  const currentPendingWeek =
    weeklyPayouts.find(
      (week) =>
        week.finalTransferAmountCents > 0 &&
        week.payoutStatus !== "PAID" &&
        !week.payoutId
    ) ?? null;

  const defaultWeekKey = currentWeekMeta.weekKey;

  const membershipCharges = await db.membershipCharge.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      id: true,
      amountCents: true,
      currency: true,
      status: true,
      createdAt: true,
      paidAt: true,
      failedAt: true,
    },
  });

  return {
    driver: {
      id: driver.id,
      name: driver.name ?? null,
      email: driver.email,
      stripeConnectedAccountId: driver.stripeConnectedAccountId ?? null,
      stripePayoutsEnabled: driver.stripePayoutsEnabled,
      stripeChargesEnabled: driver.stripeChargesEnabled,
      stripeAccountReady: driver.stripeAccountReady,
      externalBankLast4: driver.externalBankLast4 ?? null,
      externalBankName: driver.externalBankName ?? null,
    },
    payouts: payouts.map((payout) => ({
      id: payout.id,
      amountCents: payout.amountCents,
      currency: payout.currency,
      status: String(payout.status),
      provider: payout.provider,
      providerRef: payout.providerRef ?? null,
      payoutWeekKey: payout.payoutWeekKey ?? null,
      payoutWeekStart: toIso(payout.payoutWeekStart),
      payoutWeekEnd: toIso(payout.payoutWeekEnd),
      cardPayableNetAmountCents: payout.cardPayableNetAmountCents,
      cashRideServiceFeeOffsetCents: payout.cashRideServiceFeeOffsetCents,
      driverDisputeFeeCents: payout.driverDisputeFeeCents,
      createdAt: payout.createdAt.toISOString(),
    })),
    serviceFees: {
      totalFeesCents: serviceFeeCents,
      currency: "USD",
      rideCount: allTransactions.length,
    },
    earningsSummary: {
      grossAmountCents,
      serviceFeeCents,
      netAmountCents,
      pendingNetAmountCents,
      paidNetAmountCents: paidPayoutAmountCents,
      rideCount: allTransactions.length,
      bankPayoutEligibleNetAmountCents,
      excludedFromBankPayoutNetAmountCents,
      refundFeeChargedToDriverCents,
      netAfterDisputeFeeCents,
    },
    transactions: allTransactions,
    cancellationCompensation,
    weeklyPayouts,
    payoutView: {
      defaultWeekKey,
      lastPaidWeekKey: lastPaidWeek?.key ?? null,
      currentPendingWeekKey: currentPendingWeek?.key ?? null,
      weekOptions: weeklyPayouts.map((week) => ({
        key: week.key,
        label: week.label,
        payoutStatus: week.payoutStatus,
        payoutAmountCents: week.payoutAmountCents,
        includedNetAmountCents: week.includedNetAmountCents,
        includedRideCount: week.includedRideCount,
        excludedRideCount: week.excludedRideCount,
        finalTransferAmountCents: week.finalTransferAmountCents,
        cashRideServiceFeeOffsetCents: week.cashRideServiceFeeOffsetCents,
        driverDisputeFeeCents: week.driverDisputeFeeCents,
        netAfterDisputeFeeCents: week.netAfterDisputeFeeCents,
      })),
    },
    membershipCharges: membershipCharges.map((charge) => ({
      id: charge.id,
      amountCents: charge.amountCents,
      currency: charge.currency,
      status: String(charge.status),
      createdAt: charge.createdAt.toISOString(),
      paidAt: toIso(charge.paidAt),
      failedAt: toIso(charge.failedAt),
    })),
  };
}