// OATH: Clean file
// FILE: app/api/rider/disputes/route.ts

import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";

import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";

type SessionUser = {
  id?: string | null;
};

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as SessionUser | undefined;

    const riderId = user?.id?.trim();

    if (!riderId) {
      return NextResponse.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 }
      );
    }

    const unfiled=await prisma.booking.findMany({
      where:{riderId,status:"COMPLETED",paymentType:"CARD",cashNotPaidAt:{not:null},fallbackCardChargedAt:{not:null},disputes:{none:{}}},
      orderBy:{fallbackCardChargedAt:"desc"},
      select:{id:true,rideId:true,cashNotPaidReason:true,fallbackCardChargedAt:true,finalAmountCents:true,currency:true,
        ride:{select:{originCity:true,destinationCity:true,driver:{select:{name:true}}}}}
    });
    const disputes = await prisma.dispute.findMany({
      where: { riderId },
      orderBy: { createdAt: "desc" },
      select: {
        bookingId: true,
        rideId: true,
        status: true,
        createdAt: true,
        booking: {
          select: {
            finalAmountCents: true,
            currency: true,
            fallbackCardChargedAt: true,
            cashNotPaidReason: true,
            ride: {
              select: {
                originCity: true,
                destinationCity: true,
                driver: {
                  select: {
                    name: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    return NextResponse.json({
      ok: true,
      disputes: [...unfiled.map(b=>({
        bookingId:b.id,rideId:b.rideId,disputeStatus:null,riderDisputedAt:null,
        routeLabel:b.ride.originCity+" → "+b.ride.destinationCity,driverName:b.ride.driver?.name??null,
        amountCents:b.finalAmountCents,currency:b.currency,driverReportedReason:b.cashNotPaidReason,
        fallbackCardChargedAt:b.fallbackCardChargedAt?.toISOString()??null
      })), ...disputes.map((d) => ({
        bookingId: d.bookingId,
        rideId: d.rideId,
        disputeStatus: d.status,
        riderDisputedAt: d.createdAt.toISOString(),
        routeLabel: d.booking?.ride
          ? `${d.booking.ride.originCity} → ${d.booking.ride.destinationCity}`
          : "Unknown route",
        driverName: d.booking?.ride?.driver?.name ?? null,
        amountCents: d.booking?.finalAmountCents ?? null,
        currency: d.booking?.currency ?? "USD",
        driverReportedReason: d.booking?.cashNotPaidReason ?? null,
        fallbackCardChargedAt: d.booking?.fallbackCardChargedAt
          ? d.booking.fallbackCardChargedAt.toISOString()
          : null,
      }))],
    });
  } catch (error) {
    console.error("[GET /api/rider/disputes] error:", error);

    return NextResponse.json(
      { ok: false, error: "Failed to load disputes." },
      { status: 500 }
    );
  }
}
