// app/api/admin/rides/route.ts
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { adminRidePaymentSelect, shapeAdminRidePayment } from "@/lib/payments/adminRidePaymentView";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function jsonError(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

export async function GET(req: Request) {
  const session = await getServerSession(authOptions);
  const role = (session?.user as any)?.role as string | undefined;

  if (!session) return jsonError(401, "Not authenticated");
  if (role !== "ADMIN") return jsonError(403, "Admin only");

  const identifier = new URL(req.url).searchParams.get("identifier")?.trim() || "";
  if (identifier && !/^[A-Za-z0-9_-]{1,255}$/.test(identifier)) {
    return jsonError(400, "Invalid identifier");
  }

  // Exact identifier lookup is not limited by the recent-rides window.
  // Stripe identifiers are case-sensitive. Never normalize them to lower case.
  const matchingRideIds = identifier ? new Set<string>([identifier]) : null;
  if (matchingRideIds) {
    const [bookings, payments] = await Promise.all([
      prisma.booking.findMany({
        where: { OR: [{ id: identifier }, { stripePaymentIntentId: identifier }] },
        select: { rideId: true },
      }),
      prisma.ridePayment.findMany({
        where: { OR: [{ id: identifier }, { stripePaymentIntentId: identifier }, { stripeChargeId: identifier }] },
        select: { rideId: true },
      }),
    ]);
    for (const row of [...bookings, ...payments]) matchingRideIds.add(row.rideId);
  }

  const rides = await prisma.ride.findMany({
    orderBy: { updatedAt: "desc" },
    where: matchingRideIds
      ? { id: { in: [...matchingRideIds] } }
      : undefined,
    take: matchingRideIds ? undefined : 300,
    include: {
      _count: { select: { bookings: true } },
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

          createdAt: true,
          updatedAt: true,
        },
      },
    },
  });

  const payments = rides.length ? await prisma.ridePayment.findMany({
    where: { rideId: { in: rides.map(r => r.id) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: adminRidePaymentSelect,
  }) : [];
  const paymentsByRide = new Map<string, typeof payments>();
  for (const payment of payments) {
    const group = paymentsByRide.get(payment.rideId) ?? [];
    group.push(payment);
    paymentsByRide.set(payment.rideId, group);
  }
  const now = new Date();
  const shaped = rides.map((r) => {
    const b = (r as any).bookings?.[0] ?? null;

    return {
      id: r.id,
      status: r.status,

      originCity: r.originCity,
      destinationCity: r.destinationCity,
      departureTime: r.departureTime?.toISOString?.() ?? null,

      tripStartedAt: r.tripStartedAt?.toISOString?.() ?? null,
      tripCompletedAt: r.tripCompletedAt?.toISOString?.() ?? null,

      distanceMiles: r.distanceMiles ?? null,
      passengerCount: r.passengerCount ?? null,
      totalPriceCents: r.totalPriceCents ?? null,

      createdAt: r.createdAt?.toISOString?.() ?? null,
      updatedAt: r.updatedAt?.toISOString?.() ?? null,

      rider: r.rider ?? null,
      driver: r.driver ?? null,
      bookingCount: r._count.bookings,

      payments: (paymentsByRide.get(r.id) ?? []).map(p => shapeAdminRidePayment(p, r.status, now)),

      latestBooking: b
        ? {
            ...b,
            createdAt: b.createdAt?.toISOString?.() ?? null,
            updatedAt: b.updatedAt?.toISOString?.() ?? null,
            cashNotPaidAt: b.cashNotPaidAt?.toISOString?.() ?? null,
            cashDiscountRevokedAt: b.cashDiscountRevokedAt?.toISOString?.() ?? null,
            fallbackCardChargedAt: b.fallbackCardChargedAt?.toISOString?.() ?? null,
          }
        : null,
    };
  });

  return NextResponse.json({ ok: true, rides: shaped }, { headers: { "Cache-Control": "no-store" } });
}