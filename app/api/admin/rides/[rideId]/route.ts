// app/api/admin/rides/[rideId]/route.ts
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { DisputeStatus } from "@prisma/client";
import { readAdminCancellationFeeView } from "@/lib/payments/adminCancellationFeeView";
import { adminRidePaymentSelect, shapeAdminRidePayment } from "@/lib/payments/adminRidePaymentView";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function jsonError(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

type Ctx = { params: { rideId: string } | Promise<{ rideId: string }> };

function toIsoOrNull(d: Date | null | undefined) {
  return d ? d.toISOString() : null;
}

export async function GET(_: Request, ctx: Ctx) {
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role as string | undefined;

  if (!session) return jsonError(401, "Not authenticated");
  if (role !== "ADMIN") return jsonError(403, "Admin only");

  const params = await Promise.resolve(ctx.params);
  const rideId = decodeURIComponent(params?.rideId || "");
  if (!rideId) return jsonError(400, "Missing rideId");

  try {
    const ride = await prisma.ride.findUnique({
      where: { id: rideId },
      include: {
        driver: { select: { id: true, name: true, email: true, publicId: true } },
        rider: { select: { id: true, name: true, email: true } },
        bookings: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            status: true,

            paymentType: true,
            cashDiscountBps: true,

            originalPaymentType: true,
            originalCashDiscountBps: true,

            baseAmountCents: true,
            discountCents: true,
            finalAmountCents: true,
            currency: true,

            cashNotPaidAt: true,
            cashNotPaidByUserId: true,

            cashDiscountRevokedAt: true,
            cashDiscountRevokedReason: true,

            fallbackCardChargedAt: true,

            stripePaymentIntentId: true,
            stripePaymentIntentStatus: true,

            cashNotPaidNote: true,
            cashNotPaidReason: true,
            cashNotPaidReportedById: true,

            createdAt: true,
            updatedAt: true,
          },
        },
      },
    });

    if (!ride) return jsonError(404, "Ride not found");

    const latestBooking = ride.bookings?.[0] ?? null;

    const idsToResolve = new Set<string>();
    if (latestBooking?.cashNotPaidReportedById) {
      idsToResolve.add(String(latestBooking.cashNotPaidReportedById));
    }
    if (latestBooking?.cashNotPaidByUserId) {
      idsToResolve.add(String(latestBooking.cashNotPaidByUserId));
    }

    const resolvedUsers =
      idsToResolve.size > 0
        ? await prisma.user.findMany({
            where: { id: { in: Array.from(idsToResolve) } },
            select: { id: true, name: true, email: true, role: true },
          })
        : [];

    const userMap = new Map(resolvedUsers.map((u) => [u.id, u]));

    const latestRefundedDispute = await prisma.dispute.findFirst({
      where: {
        rideId,
        status: DisputeStatus.RESOLVED_RIDER,
        refundIssued: true,
        ...(latestBooking?.id ? { bookingId: latestBooking.id } : {}),
      },
      orderBy: [
        { refundIssuedAt: "desc" },
        { resolvedAt: "desc" },
        { createdAt: "desc" },
      ],
      select: {
        id: true,
        bookingId: true,
        rideId: true,
        status: true,
        reason: true,
        riderStatement: true,
        adminDecision: true,
        adminNotes: true,
        refundIssued: true,
        refundAmountCents: true,
        refundIssuedAt: true,
        resolvedAt: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const [payments, bookingReferences, transactions, cancellationFee] = await Promise.all([
      prisma.ridePayment.findMany({
        where: { rideId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: adminRidePaymentSelect,
      }),
      prisma.booking.findMany({
        where: { rideId },
        select: { id: true, riderId: true, status: true, stripePaymentIntentId: true },
        orderBy: { createdAt: "desc" },
      }),
      prisma.transaction.findMany({
        where: { rideId },
        select: { id: true, driverId: true, grossAmountCents: true, serviceFeeCents: true, netAmountCents: true, status: true },
      }),
      readAdminCancellationFeeView(rideId),
    ]);
    const now = new Date();
    const shaped = {
      ...ride,
      payments: payments.map(p => shapeAdminRidePayment(p, ride.status, now)),
      bookingReferences,
      transactions,
      cancellationFee,
      departureTime: toIsoOrNull(ride.departureTime),
      tripStartedAt: toIsoOrNull(ride.tripStartedAt),
      tripCompletedAt: toIsoOrNull(ride.tripCompletedAt),
      createdAt: toIsoOrNull(ride.createdAt),
      updatedAt: toIsoOrNull(ride.updatedAt),

      latestBooking: latestBooking
        ? {
            ...latestBooking,
            createdAt: toIsoOrNull(latestBooking.createdAt),
            updatedAt: toIsoOrNull(latestBooking.updatedAt),

            cashNotPaidAt: toIsoOrNull(latestBooking.cashNotPaidAt),
            cashDiscountRevokedAt: toIsoOrNull(latestBooking.cashDiscountRevokedAt),
            fallbackCardChargedAt: toIsoOrNull(latestBooking.fallbackCardChargedAt),

            cashNotPaidReportedBy: latestBooking.cashNotPaidReportedById
              ? userMap.get(String(latestBooking.cashNotPaidReportedById)) ?? null
              : null,

            cashNotPaidMarkedBy: latestBooking.cashNotPaidByUserId
              ? userMap.get(String(latestBooking.cashNotPaidByUserId)) ?? null
              : null,
          }
        : null,

      latestRefundedDispute: latestRefundedDispute
        ? {
            ...latestRefundedDispute,
            refundIssuedAt: toIsoOrNull(latestRefundedDispute.refundIssuedAt),
            resolvedAt: toIsoOrNull(latestRefundedDispute.resolvedAt),
            createdAt: toIsoOrNull(latestRefundedDispute.createdAt),
            updatedAt: toIsoOrNull(latestRefundedDispute.updatedAt),
          }
        : null,

      bookings: undefined as never,
    };

    return NextResponse.json(
      { ok: true, ride: shaped },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e: any) {
    console.error("[api/admin/rides/[rideId]] error:", e);
    return jsonError(500, e?.message || "Internal server error");
  }
}
