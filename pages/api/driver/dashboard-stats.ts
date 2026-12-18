// OATH: Clean replacement file
// FILE: pages/api/driver/dashboard-stats.ts

import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth/next";
import { authOptions } from "../auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { BookingStatus, NotificationType, RideStatus } from "@prisma/client";
import { buildDriverPayoutView } from "@/lib/payouts/buildDriverPayoutView";
import type { CancellationCompensationAmounts } from "@/lib/payouts/cancellationCompensation";

type DashboardRide = {
  id: string;

  // keep original departure timestamp for reference/display if needed
  departureTime: string;
  departureTimeMs: number;

  // use this for dashboard filtering/sorting so it matches portal behavior
  effectiveTime: string;
  effectiveTimeMs: number;

  status: string;

  // Legacy field remains the net figure, never a fare estimate.
  totalPriceCents: number | null;
  driverNetCents: number | null;
  driverDisputeFeeCents: number | null;
  netAfterDisputeFeeCents: number | null;
  grossAmountCents: number | null;
  platformFeeCents: number | null;
  accountingStatus: "AVAILABLE" | "UNAVAILABLE";
  payoutEligible: boolean | null;
  settlementLabel: string | null;
  exclusionReason: string | null;
  distanceMiles: number;
  originCity: string;
  destinationCity: string;
  bookingId: string | null;
  paymentType: string | null;
  originalPaymentType: string | null;
  refundIssued: boolean | null;
  refundAmountCents: number | null;
  refundIssuedAt: string | null;
};

type CancelledDashboardRide = {
  id: string;
  originCity: string;
  destinationCity: string;
  departureTime: string;
  cancelledAt: string | null;
  cancelledBy: "RIDER" | "UNKNOWN";
  compensation: CancellationCompensationAmounts | null;
  paymentType: string | null;
};

type DashboardStatsResponse =
  | { ok: true; rides: DashboardRide[]; cancelledRides: CancelledDashboardRide[] }
  | { ok: false; error: string };

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<DashboardStatsResponse>
) {
  if (req.method !== "GET") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  res.setHeader(
    "Cache-Control",
    "no-store, no-cache, must-revalidate, proxy-revalidate"
  );
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  res.setHeader("Surrogate-Control", "no-store");

  const session = await getServerSession(req, res, authOptions);
  const user = session?.user as
    | ({ id?: string; role?: "RIDER" | "DRIVER" | "ADMIN" } & Record<string, unknown>)
    | undefined;

  if (!user?.id) {
    return res.status(401).json({ ok: false, error: "Not authenticated" });
  }

  if (user.role !== "DRIVER" && user.role !== "ADMIN") {
    return res
      .status(403)
      .json({ ok: false, error: "Only drivers can access dashboard stats" });
  }

  const driverId = user.id;

  try {
    const rides = await prisma.ride.findMany({
      where: {
        driverId,
        status: RideStatus.COMPLETED,
      },
      orderBy: {
        updatedAt: "desc",
      },
      select: {
        id: true,
        departureTime: true,
        tripCompletedAt: true,
        status: true,
        distanceMiles: true,
        originCity: true,
        destinationCity: true,
      },
    });

    // The shared view is the only source of financial amounts. Preserve the
    // existing ADMIN self-scope, but do not invent a driver ledger for admins.
    const ledger = user.role === "DRIVER" ? await buildDriverPayoutView(driverId) : null;
    const ledgerRows = ledger?.transactions ?? [];
    const compensationByRide = new Map((ledger?.cancellationCompensation ?? []).map(row => [row.rideId, row]));
    type LedgerRow = (typeof ledgerRows)[number];
    const ledgerByRideId = new Map<string, LedgerRow | null>();
    for (const row of ledgerRows) {
      // Duplicate ledger rows are not silently counted or arbitrarily selected.
      ledgerByRideId.set(row.rideId, ledgerByRideId.has(row.rideId) ? null : row);
    }

    const settlementLabels: Record<string, string> = {
      CARD_PAYOUT: "Card payment",
      CASH_COLLECTED: "Cash collected",
      CASH_PRESERVED: "Cash preserved",
      REFUND_ADJUSTED: "Refund adjusted",
      UNKNOWN: "Settlement requires review",
    };

    const mapped: DashboardRide[] = rides.map((ride) => {
      const row = ledgerByRideId.get(ride.id) ?? null;
      const effectiveDate = ride.tripCompletedAt ?? ride.departureTime;
      // Match the earnings ledger's total: recorded net less the separately
      // recorded dispute adjustment. Do not clamp a negative adjustment away.
      const netAfterDisputeFeeCents = row ? row.netAmountCents - row.driverDisputeFeeCents : null;
      return {
        id: ride.id,
        departureTime: ride.departureTime.toISOString(),
        departureTimeMs: ride.departureTime.getTime(),
        effectiveTime: effectiveDate.toISOString(),
        effectiveTimeMs: effectiveDate.getTime(),
        status: String(ride.status),
        totalPriceCents: netAfterDisputeFeeCents,
        driverNetCents: row?.netAmountCents ?? null,
        driverDisputeFeeCents: row?.driverDisputeFeeCents ?? null,
        netAfterDisputeFeeCents,
        grossAmountCents: row?.grossAmountCents ?? null,
        platformFeeCents: row?.serviceFeeCents ?? null,
        accountingStatus: row ? "AVAILABLE" : "UNAVAILABLE",
        payoutEligible: row?.payoutEligible ?? null,
        settlementLabel: row ? settlementLabels[row.settlementType] ?? "Settlement requires review" : null,
        exclusionReason: row?.exclusionReason ?? null,
        distanceMiles: ride.distanceMiles ?? 0,
        originCity: ride.originCity ?? "",
        destinationCity: ride.destinationCity ?? "",
        bookingId: row?.bookingId ?? null,
        paymentType: row?.paymentType ?? null,
        originalPaymentType: row?.originalPaymentType ?? null,
        refundIssued: row?.refundIssued ?? null,
        refundAmountCents: row?.refundAmountCents ?? null,
        refundIssuedAt: row?.refundIssuedAt ?? null,
      };
    });
    mapped.sort((a, b) => b.effectiveTimeMs - a.effectiveTimeMs);

    // A read/acknowledged notification is still a historical event.
    // Legacy assigned cancellations without an event have unknown actor/date.
    const cancelled = await prisma.ride.findMany({
      where: {
        driverId,
        status: RideStatus.CANCELLED,
        tripStartedAt: null,
        tripCompletedAt: null,
      },
      select: {
        id: true,
        originCity: true,
        destinationCity: true,
        departureTime: true,
        cancelledAt: true,
        notifications: {
          where: { userId: driverId, type: NotificationType.RIDE_CANCELLED_BY_RIDER },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 1,
          select: {
            createdAt: true,
            booking: { select: { paymentType: true, originalPaymentType: true } },
          },
        },
        bookings: {
          where: { status: BookingStatus.CANCELLED },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 2,
          select: { paymentType: true, originalPaymentType: true },
        },
      },
    });

    const cancelledRides: CancelledDashboardRide[] = cancelled.map((ride) => {
      const event = ride.notifications[0];
      const booking = event?.booking ?? (ride.bookings.length === 1 ? ride.bookings[0] : null);
      return {
        id: ride.id,
        originCity: ride.originCity,
        destinationCity: ride.destinationCity,
        departureTime: ride.departureTime.toISOString(),
        cancelledAt: ride.cancelledAt?.toISOString() ?? event?.createdAt.toISOString() ?? null,
        cancelledBy: event ? "RIDER" : "UNKNOWN",
        compensation: compensationByRide.get(ride.id) ?? null,
        paymentType: booking?.originalPaymentType ?? booking?.paymentType ?? null,
      };
    });

    return res.status(200).json({ ok: true, rides: mapped, cancelledRides });
  } catch (err) {
    console.error("Error loading dashboard stats", err);
    return res
      .status(500)
      .json({ ok: false, error: "Failed to load dashboard stats" });
  }
}