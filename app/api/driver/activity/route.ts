// app/api/driver/activity/route.ts

import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";
import { getServerSession } from "next-auth";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { getRideMeter } from "@/lib/meter/meterService";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "http://localhost:8081",
  "Access-Control-Allow-Credentials": "true",
  "Access-Control-Allow-Methods": "GET,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
  "Cache-Control": "no-store, max-age=0",
};

type AuthenticatedDriver = { userId: string };

type DriverMeter = {
  rideId: string;
  elapsedSeconds: number;
  distanceMiles: number;
  fareCents: number;
  running: boolean;
  startedAt: string;
  stoppedAt: string | null;
};

type DriverPayment = {
  status: string;
  paymentType: string | null;
  tipStatus: string | null;
  tipAmountCents: number;
  tipPercent: number | null;
  capturedAt: string | null;
  totalChargedCents: number | null;
};

type DriverRide = {
  rideId: string;
  originCity: string;
  destinationCity: string;
  originLat?: number;
  originLng?: number;
  destinationLat?: number;
  destinationLng?: number;
  departureTime: string;
  status: string;
  riderName: string | null;
  riderPublicId: string | null;
  bookingId: string | null;
  paymentType: string | null;
  cashDiscountBps: number | null;
  conversationId: string | null;
  unreadCount: number;
  tripStartedAt: string | null;
  tripCompletedAt: string | null;
  distanceMiles: number | null;
  fareCents: number;
  meter: DriverMeter | null;
  payment: DriverPayment | null;
};

type ApiResponse =
  | {
      ok: true;
      activeRide: DriverRide | null;
      accepted: DriverRide[];
      completed: DriverRide[];
      more?: boolean;
    }
  | { ok: false; error: string };

function respond(body: ApiResponse, status = 200) {
  return NextResponse.json(body, { status, headers: corsHeaders });
}

async function authenticateDriver(
  req: NextRequest
): Promise<AuthenticatedDriver | null> {
  const authorization = req.headers.get("authorization") ?? "";

  if (authorization.startsWith("Bearer ")) {
    const token = authorization.slice(7).trim();
    const secret = process.env.MOBILE_JWT_SECRET;
    if (!token || !secret) return null;

    try {
      const { payload } = await jwtVerify(
        token,
        new TextEncoder().encode(secret)
      );
      if (
        typeof payload.sub !== "string" ||
        !payload.sub ||
        payload.role !== "DRIVER"
      ) {
        return null;
      }
      return { userId: payload.sub };
    } catch {
      return null;
    }
  }

  const session = await getServerSession(authOptions);
  const user = session?.user as
    | { id?: unknown; role?: unknown }
    | undefined;

  if (
    typeof user?.id !== "string" ||
    !user.id ||
    user.role !== "DRIVER"
  ) {
    return null;
  }
  return { userId: user.id };
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: corsHeaders });
}

export async function GET(req: NextRequest) {
  try {
    const driver = await authenticateDriver(req);
    if (!driver) {
      return respond(
        { ok: false, error: "Not authenticated as a driver." },
        401
      );
    }

    const rideInclude = {
      bookings: {
        where: { status: { in: ["ACCEPTED", "COMPLETED"] } },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: {
          id: true,
          riderId: true,
          paymentType: true,
          cashDiscountBps: true,
          finalAmountCents: true,
        },
      },
      conversations: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true },
      },
      rider: { select: { name: true, publicId: true } },
    } satisfies Prisma.RideInclude;

    const rawPage=req.nextUrl.searchParams.get("filterPage");
    const page=Number(rawPage??0);
    if(!Number.isSafeInteger(page)||page<0||page>1000000)
      return NextResponse.json({ok:false,error:"Invalid page."},{status:400});
    const skip=page*20;
    const detailId=req.nextUrl.searchParams.get("completedRideId");
    const [accepted, completed] = await Promise.all([
      prisma.ride.findMany({
        where: {
          driverId: driver.userId,
          status: { in: ["ACCEPTED", "IN_ROUTE"] },
        },
        orderBy: { departureTime: "asc" },
        include: rideInclude,
      }),
      prisma.ride.findMany({
        where: { driverId: driver.userId, status: "COMPLETED", ...(detailId?{id:detailId}:{}) },
        orderBy: [{ tripCompletedAt: "desc" },{ id: "desc" }],
        skip,
        take: 20,
        include: rideInclude,
      }),
    ]);

    const allRides = [...accepted, ...completed];
    const payments = allRides.length
      ? await prisma.ridePayment.findMany({
          where: { rideId: { in: allRides.map((ride) => ride.id) } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          select: {
            rideId: true,
            riderId: true,
            status: true,
            paymentType: true,
            finalAmountCents: true,
            capturedAt: true,
            tipStatus: true,
            tipAmountCents: true,
            tipPercent: true,
          },
        })
      : [];

    const paymentByRideAndRider = new Map<
      string,
      (typeof payments)[number]
    >();

    for (const payment of payments) {
      const key = JSON.stringify([payment.rideId, payment.riderId]);
      if (!paymentByRideAndRider.has(key)) {
        paymentByRideAndRider.set(key, payment);
      }
    }

    const conversationIds = Array.from(new Set(
      allRides
        .map((ride) => ride.conversations[0]?.id ?? null)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    ));
    const unreadByConversationId: Record<string, number> = {};

    if (conversationIds.length > 0) {
      const rows = await prisma.$queryRaw<
        { conversationId: string; unreadCount: bigint }[]
      >(Prisma.sql`
        SELECT
          c."id" AS "conversationId",
          COUNT(m."id")::bigint AS "unreadCount"
        FROM "Conversation" c
        LEFT JOIN "Message" m
          ON m."conversationId" = c."id"
         AND m."createdAt" > COALESCE(c."driverLastReadAt", c."createdAt")
         AND m."senderId" <> ${driver.userId}
        WHERE c."driverId" = ${driver.userId}
          AND c."id" IN (${Prisma.join(conversationIds)})
        GROUP BY c."id"
      `);

      for (const row of rows) {
        unreadByConversationId[row.conversationId] = Number(row.unreadCount);
      }
    }

    async function mapRide(
      ride: (typeof accepted)[number]
    ): Promise<DriverRide> {
      const booking = ride.bookings[0] ?? null;
      const conversationId = ride.conversations[0]?.id ?? null;
      const riderId = booking?.riderId ?? ride.riderId;
      const paymentRecord = paymentByRideAndRider.get(
        JSON.stringify([ride.id, riderId])
      );

      const bookingFareCents =
        typeof booking?.finalAmountCents === "number" &&
        Number.isFinite(booking.finalAmountCents) &&
        booking.finalAmountCents >= 0
          ? booking.finalAmountCents
          : typeof ride.totalPriceCents === "number" &&
              Number.isFinite(ride.totalPriceCents)
            ? ride.totalPriceCents
            : 0;

      const snapshot =
        ride.status === "IN_ROUTE" || ride.status === "COMPLETED"
          ? await getRideMeter(ride.id)
          : null;

      const meter: DriverMeter | null =
        snapshot && (ride.status === "IN_ROUTE" || !snapshot.running)
          ? {
              rideId: snapshot.rideId,
              elapsedSeconds: snapshot.elapsedSeconds,
              distanceMiles: snapshot.distanceMiles,
              fareCents: snapshot.fareCents,
              running: snapshot.running,
              startedAt: snapshot.startedAt.toISOString(),
              stoppedAt: snapshot.stoppedAt?.toISOString() ?? null,
            }
          : null;

      // Only a successful, recorded capture is displayed as charged.
      const totalChargedCents =
        paymentRecord?.status === "SUCCEEDED" &&
        paymentRecord.capturedAt &&
        typeof paymentRecord.finalAmountCents === "number"
          ? paymentRecord.finalAmountCents
          : null;

      return {
        rideId: ride.id,
        originCity: ride.originCity,
        destinationCity: ride.destinationCity,
        ...((ride.status === "ACCEPTED" || ride.status === "IN_ROUTE") ? {
          originLat: ride.originLat, originLng: ride.originLng,
          destinationLat: ride.destinationLat, destinationLng: ride.destinationLng,
        } : {}),
        departureTime: ride.departureTime.toISOString(),
        status: ride.status,
        riderName: ride.rider?.name ?? null,
        riderPublicId: ride.rider?.publicId ?? null,
        bookingId: booking?.id ?? null,
        paymentType: booking?.paymentType ?? null,
        cashDiscountBps: booking?.cashDiscountBps ?? null,
        conversationId,
        unreadCount: conversationId
          ? unreadByConversationId[conversationId] ?? 0
          : 0,
        tripStartedAt: ride.tripStartedAt?.toISOString() ?? null,
        tripCompletedAt: ride.tripCompletedAt?.toISOString() ?? null,
        distanceMiles: meter?.distanceMiles ?? ride.distanceMiles ?? null,
        fareCents:
          ride.status === "IN_ROUTE" && meter
            ? meter.fareCents
            : bookingFareCents,
        meter,
        payment: paymentRecord
          ? {
              status: paymentRecord.status,
              paymentType: paymentRecord.paymentType,
              tipStatus: paymentRecord.tipStatus ?? null,
              tipAmountCents: paymentRecord.tipAmountCents ?? 0,
              tipPercent: paymentRecord.tipPercent ?? null,
              capturedAt: paymentRecord.capturedAt?.toISOString() ?? null,
              totalChargedCents,
            }
          : null,
      };
    }

    const [acceptedRides, completedRides] = await Promise.all([
      Promise.all(accepted.map(mapRide)),
      Promise.all(completed.map(mapRide)),
    ]);

    return respond({
      ok: true,
      activeRide:
        acceptedRides.find((ride) => ride.status === "IN_ROUTE") ??
        acceptedRides.find((ride) => ride.status === "ACCEPTED") ??
        null,
      accepted: acceptedRides,
      completed: completedRides,
      more: completed.length===20,
    });
  } catch (error) {
    console.error("[driver/activity] GET error:", error);
    return respond(
      { ok: false, error: "Failed to retrieve driver activity." },
      500
    );
  }
}
