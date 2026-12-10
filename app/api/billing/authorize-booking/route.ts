// app/api/billing/authorize-booking/route.ts
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { BookingStatus, PaymentType, RidePaymentStatus } from "@prisma/client";

export const dynamic = "force-dynamic";

function jsonError(status: number, error: string, details?: unknown) {
  return NextResponse.json(
    details ? { ok: false, error, details } : { ok: false, error },
    { status }
  );
}

async function requireDriverOrAdmin() {
  const session = await getServerSession(authOptions);
  const userId = (session?.user as any)?.id as string | undefined;
  const role = (session?.user as any)?.role as string | undefined;
  const isAdmin = Boolean((session?.user as any)?.isAdmin);

  if (!userId) return null;
  if (role === "DRIVER" || role === "ADMIN" || isAdmin) {
    return { userId, role, isAdmin };
  }
  return null;
}

function mapStripeStatusToRidePaymentStatus(stripeStatus: string): RidePaymentStatus {
  if (stripeStatus === "requires_capture") return RidePaymentStatus.AUTHORIZED;
  if (stripeStatus === "succeeded") return RidePaymentStatus.SUCCEEDED;
  if (stripeStatus === "canceled") return RidePaymentStatus.FAILED;
  return RidePaymentStatus.PENDING;
}

function computeAuthorizedCents(estimateCents: number) {
  const estimate = Math.max(50, Math.round(estimateCents));
  return estimate * 2;
}

export async function POST(req: Request) {
  const auth = await requireDriverOrAdmin();
  if (!auth) return jsonError(401, "Not authenticated");

  const body = (await req.json().catch(() => null)) as { bookingId?: string } | null;
  const bookingId = String(body?.bookingId || "").trim();
  if (!bookingId) return jsonError(400, "Missing bookingId");

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      status: true,
      paymentType: true,
      finalAmountCents: true,
      currency: true,
      riderId: true,
      rideId: true,
      ride: {
        select: {
          driverId: true,
          totalPriceCents: true,
        },
      },
      rider: {
        select: {
          id: true,
          stripeCustomerId: true,
          stripeDefaultPaymentId: true,
          paymentMethods: {
            where: { isDefault: true },
            orderBy: { updatedAt: "desc" },
            select: { id: true, stripePaymentMethodId: true },
            take: 1,
          },
        },
      },
    },
  });

  if (!booking) return jsonError(404, "Booking not found");

  if (!auth.isAdmin && booking.ride.driverId !== auth.userId) {
    return jsonError(403, "Forbidden");
  }

  if (booking.status !== BookingStatus.ACCEPTED) {
    return jsonError(400, `Cannot authorize for booking status ${booking.status}`);
  }

  if (booking.paymentType !== PaymentType.CARD) {
    return jsonError(400, "Booking paymentType is not CARD");
  }

  const estimateCents =
    typeof booking.finalAmountCents === "number" && booking.finalAmountCents > 0
      ? booking.finalAmountCents
      : booking.ride.totalPriceCents ?? 0;

  if (!Number.isFinite(estimateCents) || estimateCents < 50) {
    return jsonError(400, "Invalid estimated amount for authorization.");
  }

  const authorizedCents = computeAuthorizedCents(estimateCents);
  const bufferCents = authorizedCents - estimateCents;

  const rider = booking.rider;
  if (!rider?.stripeCustomerId) {
    return jsonError(400, "Rider has no Stripe customer. Add a payment method first.");
  }

  const defaultPm =
    rider.paymentMethods?.[0]?.stripePaymentMethodId ||
    rider.stripeDefaultPaymentId ||
    null;

  if (!defaultPm) {
    return jsonError(400, "No default payment method found for rider.");
  }


  if (!booking.riderId) {
    return jsonError(409, "Booking is missing rider identity.");
  }

  const idempotencyKey =
    `ride_auth:${booking.rideId}:${booking.riderId}`;

  const stripeCurrency =
    (process.env.STRIPE_CURRENCY || "usd").toLowerCase();

  // Search across all authorization paths,
  // including historical authorization keys.
  const existingPayments =
    await prisma.ridePayment.findMany({
      where: {
        rideId: booking.rideId,
        OR: [
          { paymentType: PaymentType.CARD },
          { provider: "STRIPE" },
          { stripePaymentIntentId: { not: null } },
        ],
      },
      orderBy: {
        createdAt: "desc",
      },
      take: 2,
      select: {
        id: true,
        riderId: true,
        provider: true,
        paymentType: true,
        capturedAt: true,
        stripePaymentIntentId: true,
        status: true,
        currency: true,
        amountCents: true,
        finalAmountCents: true,
      },
    });

  if (existingPayments.length > 1) {
    return jsonError(
      409,
      "Multiple card payment records exist. Manual reconciliation is required."
    );
  }

  const existing = existingPayments[0] ?? null;

  if (existing) {
    if (
      existing.riderId !== booking.riderId ||
      existing.provider !== "STRIPE" ||
      existing.paymentType !== PaymentType.CARD ||
      existing.capturedAt !== null ||
      !existing.stripePaymentIntentId ||
      (
        existing.status !== RidePaymentStatus.AUTHORIZED &&
        existing.status !== RidePaymentStatus.PENDING
      )
    ) {
      return jsonError(
        409,
        "Existing payment requires reconciliation before another authorization."
      );
    }

    try {
      const existingPi =
        await stripe.paymentIntents.retrieve(
          existing.stripePaymentIntentId
        );

      if (
        existingPi.status !== "requires_capture" ||
        existingPi.capture_method !== "manual" ||
        existingPi.metadata.rideId !== booking.rideId ||
        existingPi.metadata.bookingId !== booking.id ||
        existingPi.metadata.riderId !== booking.riderId ||
        existingPi.currency.toLowerCase() !== stripeCurrency ||
        existing.currency.toLowerCase() !== stripeCurrency ||
        existingPi.amount_capturable !== existing.amountCents
      ) {
        return jsonError(
          409,
          "Existing Stripe authorization could not be verified. Manual reconciliation is required."
        );
      }

      return NextResponse.json({
        ok: true,
        reused: true,
        paymentIntentId: existingPi.id,
        status: existing.status,
        stripeStatus: existingPi.status,
        capturable: true,
        authorizedAmountCents: existing.amountCents,
        estimatedAmountCents: existing.finalAmountCents,
        bufferCents:
          typeof existing.finalAmountCents === "number"
            ? Math.max(
                0,
                existing.amountCents -
                  existing.finalAmountCents
              )
            : 0,
      });
    } catch (error) {
      console.error(
        "[authorize-booking] Existing authorization verification failed:",
        error
      );

      return jsonError(
        502,
        "Unable to verify the existing Stripe authorization."
      );
    }
  }


  let pi;
  try {
    pi = await stripe.paymentIntents.create(
      {
        amount: authorizedCents,
        currency: stripeCurrency,
        customer: rider.stripeCustomerId,
        payment_method: defaultPm,
        capture_method: "manual",
        confirm: true,
        off_session: true,
        metadata: {
          bookingId: booking.id,
          rideId: booking.rideId,
          riderId: booking.riderId || "",
          kind: "ride_authorization",
          estimatedCents: String(estimateCents),
          authorizedCents: String(authorizedCents),
          bufferCents: String(bufferCents),
          authModel: "2x_estimate",
        },
      },
      { idempotencyKey }
    );
    // Verify the current state, including when Stripe
    // returns a previously processed idempotent request.
    pi = await stripe.paymentIntents.retrieve(pi.id);
  } catch (e: any) {
    return jsonError(400, "Stripe authorization failed", {
      message: e?.message || String(e),
    });
  }

  // Only record an authorization after Stripe
  // confirms that the expected funds are capturable.
  if (
    pi.status !== "requires_capture" ||
    pi.capture_method !== "manual" ||
    pi.amount_capturable !== authorizedCents ||
    pi.currency.toLowerCase() !== stripeCurrency ||
    pi.metadata.rideId !== booking.rideId ||
    pi.metadata.bookingId !== booking.id ||
    pi.metadata.riderId !== booking.riderId
  ) {
    console.error(
      "[authorize-booking] Stripe authorization requires review:",
      {
        rideId: booking.rideId,
        paymentIntentId: pi.id,
        stripeStatus: pi.status,
        expectedAmountCents: authorizedCents,
        capturableAmountCents: pi.amount_capturable,
      }
    );

    return jsonError(
      402,
      "Card authorization could not be confirmed."
    );
  }

  const mappedStatus = mapStripeStatusToRidePaymentStatus(pi.status);

  const base = booking.ride.totalPriceCents ?? estimateCents;
  const discount = Math.max(0, base - estimateCents);

  await prisma.ridePayment.create({
    data: {
      rideId: booking.rideId,
      riderId: booking.riderId!,
      amountCents: authorizedCents,
      finalAmountCents: estimateCents,
      currency: stripeCurrency,
      provider: "STRIPE",
      status: mappedStatus,
      authorizedAt:
        mappedStatus === RidePaymentStatus.AUTHORIZED ? new Date() : null,
      baseAmountCents: base,
      discountCents: discount,
      idempotencyKey,
      paymentType: PaymentType.CARD,
      stripeCustomerId: rider.stripeCustomerId,
      stripePaymentIntentId: pi.id,
      paymentMethodId: rider.paymentMethods?.[0]?.id ?? null,
    } as any,
  });

  if (rider.paymentMethods?.[0]?.id) {
    await prisma.booking.update({
      where: { id: booking.id },
      data: { paymentMethodId: rider.paymentMethods[0].id },
    });
  }

  return NextResponse.json({
    ok: true,
    paymentIntentId: pi.id,
    stripeStatus: pi.status,
    capturable: pi.status === "requires_capture",
    estimatedAmountCents: estimateCents,
    authorizedAmountCents: authorizedCents,
    bufferCents,
  });
}