import { schedulePayment } from "@/lib/payments/rideQueue";
import { tipWindowMs, usesShortWindow } from "@/lib/payments/rideTimeout";
// pages/api/driver/complete-ride.ts
import { useSandboxPricing, priceAtCompletion } from "@/lib/payments/activeUsage";
import type { NextApiRequest, NextApiResponse } from "next";
import { getDriverRouteUser, prepareDriverRoute } from "@/lib/mobile/driverRouteAuth";
import {
  BookingStatus,
  PaymentType,
  RidePaymentStatus,
  RideStatus,
  TipStatus,
  TransactionStatus,
  UserRole,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { guardMembership } from "@/lib/guardMembership";
import { calculateFare } from "@/lib/meter/calculateFare";

type ApiResponse =
  | {
      ok: true;
      payment?: {
        method: "CARD" | "CASH";
        amountCents: number;
        stripeStatus?: string;
      };
      billing?: {
        finalFareCents: number;
        collectedAmountCents: number;
        outstandingAmountCents: number;
        note?: string;
      };
    }
  | { ok: false; error: string };

type CompleteRideBody = {
  rideId?: string;
  // Legacy fields are intentionally ignored. The server owns the meter.
  elapsedSeconds?: number | null;
  distanceMiles?: number | null;
  fareCents?: number | null;
  unpaid?: boolean;
  note?: string | null;
};

const TIP_WINDOW_MS = 24 * 60 * 60 * 1000;
function asMessage(err: unknown) {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "Unknown error";
}
function clampCashDiscountBps(bps: unknown) {
  if (typeof bps !== "number" || !Number.isFinite(bps)) return 0;
  return Math.min(5000, Math.max(0, Math.round(bps)));
}
function computeReceipt(baseCents: number, cashDiscountBps: number) {
  const baseAmountCents = Math.max(0, Math.round(baseCents));
  const bps = clampCashDiscountBps(cashDiscountBps);
  const discountCents = bps > 0 ? Math.round(baseAmountCents * (bps / 10000)) : 0;
  const finalAmountCents = Math.max(0, baseAmountCents - discountCents);
  return {
    baseAmountCents,
    discountCents,
    finalAmountCents,
  };
}
function computeDriverSplit(collectedAmountCents: number, serviceFeeCents: number) {
  const grossAmountCents = Math.max(0, Math.round(collectedAmountCents));
  const netAmountCents = Math.max(0, grossAmountCents - serviceFeeCents);
  return {
    grossAmountCents,
    serviceFeeCents,
    netAmountCents,
  };
}
async function upsertCashPaymentAndTransaction(args: {
  rideId: string;
  riderId: string;
  driverId: string;
  baseAmountCents: number;
  discountCents: number;
  finalAmountCents: number;
  usageFeeCents: number;
}) {
  const paymentKey = `cash_complete:${args.rideId}:${args.riderId}`;
  const split = computeDriverSplit(args.finalAmountCents, args.usageFeeCents);
  const now = new Date();
  const existingPayment = await prisma.ridePayment.findFirst({
    where: { idempotencyKey: paymentKey },
    select: { id: true },
  });
  if (existingPayment) {
    await prisma.ridePayment.update({
      where: { id: existingPayment.id },
      data: {
        amountCents: args.finalAmountCents,
        currency: "usd",
        status: RidePaymentStatus.SUCCEEDED,
        provider: "CASH",
        paymentType: PaymentType.CASH,
        baseAmountCents: args.baseAmountCents,
        discountCents: args.discountCents,
        finalAmountCents: args.finalAmountCents,
        capturedAt: now,
      } as any,
    });
  } else {
    await prisma.ridePayment.create({
      data: {
        rideId: args.rideId,
        riderId: args.riderId,
        amountCents: args.finalAmountCents,
        currency: "usd",
        status: RidePaymentStatus.SUCCEEDED,
        provider: "CASH",
        paymentType: PaymentType.CASH,
        baseAmountCents: args.baseAmountCents,
        discountCents: args.discountCents,
        finalAmountCents: args.finalAmountCents,
        capturedAt: now,
        idempotencyKey: paymentKey,
      } as any,
    });
  }
  const existingTransaction = await prisma.transaction.findFirst({
    where: {
      rideId: args.rideId,
      driverId: args.driverId,
    },
    select: { id: true },
  });
  if (existingTransaction) {
    await prisma.transaction.update({
      where: { id: existingTransaction.id },
      data: {
        grossAmountCents: split.grossAmountCents,
        serviceFeeCents: split.serviceFeeCents,
        netAmountCents: split.netAmountCents,
        status: TransactionStatus.COMPLETED,
      },
    });
  } else {
    await prisma.transaction.create({
      data: {
        rideId: args.rideId,
        driverId: args.driverId,
        grossAmountCents: split.grossAmountCents,
        serviceFeeCents: split.serviceFeeCents,
        netAmountCents: split.netAmountCents,
        status: TransactionStatus.COMPLETED,
      },
    });
  }
}
export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse>
) {
  const trace = process.env.NODE_ENV === "development" && !process.env.VERCEL;
  if (trace && req.method === "GET" && req.query.probe === "10a2") {
    const at = new Date();
    console.info("[10A2] local completion handler", {
      testKey: process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_") === true,
      tipMinutes: (usesShortWindow(at) ? tipWindowMs : TIP_WINDOW_MS) / 60000,
      pricingEnabled: useSandboxPricing(at),
      cardFeeEnabled: process.env.HDRIVEN_CARD_FEE_SANDBOX === "true",
    });
  }
  if (prepareDriverRoute(req, res)) return;

  const requestStartedAt = Date.now();
  const mark = (label: string) => {
    console.log(`[complete-ride] ${label}: ${Date.now() - requestStartedAt}ms`);
  };

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const user = await getDriverRouteUser(req, res);

    if (!user?.id) {
      return res.status(401).json({ ok: false, error: "Not authenticated" });
    }
    if (user.role !== UserRole.DRIVER) {
      return res.status(403).json({
        ok: false,
        error: "Only drivers can complete rides.",
      });
    }

    const body = (req.body ?? {}) as CompleteRideBody;
    const rideId = typeof body.rideId === "string" ? body.rideId.trim() : "";
    if (!rideId) {
      return res.status(400).json({ ok: false, error: "rideId is required" });
    }

    const driverId = user.id;
    const [profile, gate] = await Promise.all([
      prisma.driverProfile.findUnique({
        where: { userId: driverId },
        select: { verificationStatus: true },
      }),
      guardMembership({
        userId: driverId,
        role: UserRole.DRIVER,
        allowTrial: true,
      }),
    ]);

    if (!profile) {
      return res.status(403).json({
        ok: false,
        error: "Driver profile missing. Complete driver setup first.",
      });
    }
    if (profile.verificationStatus !== "APPROVED") {
      return res.status(403).json({
        ok: false,
        error: `Driver verification required. Status: ${profile.verificationStatus}`,
      });
    }
    if (!gate.ok) {
      return res.status(403).json({
        ok: false,
        error: gate.error || "Membership required.",
      });
    }

    // The Ride row lock is shared with vehicle GPS updates. This ensures
    // the last accepted GPS observation and final meter snapshot cannot race.
    const result = await prisma.$transaction(
      async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "Ride"
          WHERE "id" = ${rideId}
            AND "driverId" = ${driverId}
          FOR UPDATE
        `;

        if (lockedRows.length === 0) {
          return { ok: false as const, status: 404, error: "Ride not found for this driver." };
        }

        const ride = await tx.ride.findUnique({
          where: { id: rideId },
          include: {
            bookings: {
              where: {
                status: {
                  in: [BookingStatus.ACCEPTED, BookingStatus.COMPLETED],
                },
              },
              orderBy: { createdAt: "asc" },
              take: 1,
              select: {
                id: true,
                riderId: true,
                paymentType: true,
                cashDiscountBps: true,
              },
            },
          },
        });

        if (!ride) {
          return { ok: false as const, status: 404, error: "Ride not found." };
        }

        if (ride.status === RideStatus.COMPLETED) {
          return {
            ok: true as const,
            alreadyCompleted: true as const,
            finalFareCents: ride.totalPriceCents ?? 0,
          };
        }

        if (ride.status !== RideStatus.IN_ROUTE || !ride.tripStartedAt) {
          return {
            ok: false as const,
            status: 409,
            error: `Ride must have a running meter to complete (current: ${ride.status}).`,
          };
        }

        const booking = ride.bookings[0] ?? null;
        if (!booking || !booking.riderId) {
          return {
            ok: false as const,
            status: 409,
            error: "An accepted booking with a rider is required.",
          };
        }

        const meter = await tx.rideMeter.findUnique({
          where: { rideId },
        });
        if (!meter?.startedAt || meter.stoppedAt !== null) {
          return {
            ok: false as const,
            status: 409,
            error: "An active authoritative RideMeter is required to complete the ride.",
          };
        }

        const completionTime = new Date();
        const finalMeter = calculateFare({
          startedAt: meter.startedAt,
          asOf: completionTime,
          distanceMiles: meter.distanceMiles,
          rates: {
            baseFareCents: meter.baseFareCents,
            perMinuteCents: meter.perMinuteCents,
            perMileCents: meter.perMileCents,
          },
        });

        const paymentType = booking.paymentType ?? PaymentType.CARD;
        const isCash = paymentType === PaymentType.CASH;
        const receipt = computeReceipt(
          finalMeter.fareCents,
          isCash ? booking.cashDiscountBps ?? 0 : 0
        );

        const pricing = await priceAtCompletion(tx, completionTime, receipt.finalAmountCents);

        // Keep meter, ride, booking, and location cleanup atomic.
        await tx.rideMeter.update({
          where: { rideId },
          data: {
            stoppedAt: completionTime,
            elapsedSeconds: finalMeter.elapsedSeconds,
            distanceMiles: finalMeter.distanceMiles,
            fareCents: finalMeter.fareCents,
          },
        });

        await tx.ride.update({
          where: { id: rideId },
          data: {
            status: RideStatus.COMPLETED,
            ...pricing,
            deductCardFee: paymentType === PaymentType.CARD && useSandboxPricing(completionTime) &&
              process.env.HDRIVEN_CARD_FEE_SANDBOX === "true",
            tripCompletedAt: completionTime,
            distanceMiles: finalMeter.distanceMiles,
            totalPriceCents: receipt.finalAmountCents,
          },
        });

        if (isCash) {
          await tx.booking.update({
            where: { id: booking.id },
            data: {
              status: BookingStatus.COMPLETED,
              paymentType: PaymentType.CASH,
              currency: "USD",
              baseAmountCents: receipt.baseAmountCents,
              discountCents: receipt.discountCents,
              finalAmountCents: receipt.finalAmountCents,
              cashNotPaidNote: body.note?.trim() || null,
            } as any,
          });
        } else {
          await tx.booking.update({
            where: { id: booking.id },
            data: {
              status: BookingStatus.COMPLETED,
              paymentType: PaymentType.CARD,
              cashDiscountBps: 0,
              currency: "USD",
              baseAmountCents: receipt.baseAmountCents,
              discountCents: receipt.discountCents,
              finalAmountCents: receipt.finalAmountCents,
            } as any,
          });
        }

        let authorizedId: string | null = null;
        if (!isCash) {
          const authorized = await tx.ridePayment.findFirst({
            where: {
              rideId,
              riderId: booking.riderId,
              paymentType: PaymentType.CARD,
              stripePaymentIntentId: { not: null },
              capturedAt: null,
              status: {
                in: [RidePaymentStatus.AUTHORIZED, RidePaymentStatus.PENDING],
              },
            },
            orderBy: { createdAt: "desc" },
            select: { id: true },
          });
          authorizedId = authorized?.id ?? null;

          if (authorizedId) {
            await tx.ridePayment.update({
              where: { id: authorizedId },
              data: {
                baseAmountCents: receipt.baseAmountCents,
                discountCents: receipt.discountCents,
                finalAmountCents: receipt.finalAmountCents,
                tipStatus: TipStatus.ELIGIBLE,
                tipAmountCents: 0,
                tipPercent: null,
                tipSelectedAt: null,
                tipChargedAt: null,
                tipSkippedAt: null,
                stripeTipChargeId: null,
                tipEligibleUntil: new Date(completionTime.getTime() + (usesShortWindow(completionTime) ? tipWindowMs : TIP_WINDOW_MS)),
              } as any,
            });
          }
        }

        await tx.riderLiveLocation.deleteMany({ where: { rideId } });
        await tx.vehicleLiveLocation.deleteMany({ where: { rideId } });

        return {
          ok: true as const,
          alreadyCompleted: false as const,
          paymentType,
          receipt,
          usageFeeCents: pricing.usageFeeCents,
          riderId: booking.riderId,
          completionTime,
          authorizedId,
        };
      },
      { maxWait: 5000, timeout: 15000 }
    );

    if (!result.ok) {
      return res.status(result.status).json({ ok: false, error: result.error });
    }

    if (trace) {
      console.info("[10A2] completion result", result.alreadyCompleted ?
        {alreadyCompleted:true} :
        {alreadyCompleted:false, fare:result.receipt.finalAmountCents,
          fee:result.usageFeeCents, hasAuthorization:!!result.authorizedId,
          tipMinutes:(usesShortWindow(result.completionTime) ? tipWindowMs : TIP_WINDOW_MS)/60000});
    }
    if (result.alreadyCompleted) {
      mark("already completed response");
      return res.status(200).json({
        ok: true,
        billing: {
          finalFareCents: result.finalFareCents,
          collectedAmountCents: 0,
          outstandingAmountCents: 0,
          note: "Ride was already completed.",
        },
      });
    }

    if (result.paymentType === PaymentType.CASH) {
      // Preserve the existing nonblocking cash-accounting behavior.
      void upsertCashPaymentAndTransaction({
        rideId,
        riderId: result.riderId,
        driverId,
        usageFeeCents: result.usageFeeCents,
        baseAmountCents: result.receipt.baseAmountCents,
        discountCents: result.receipt.discountCents,
        finalAmountCents: result.receipt.finalAmountCents,
      }).catch((error) => {
        console.error("[complete-ride] cash side effect failed:", error);
      });

      mark("cash completed");
      return res.status(200).json({
        ok: true,
        payment: {
          method: "CASH",
          amountCents: result.receipt.finalAmountCents,
        },
        billing: {
          finalFareCents: result.receipt.finalAmountCents,
          collectedAmountCents: result.receipt.finalAmountCents,
          outstandingAmountCents: 0,
        },
      });
    }

    if (result.authorizedId) await schedulePayment(result.authorizedId, result.completionTime);
    mark("card completed");
    return res.status(200).json({
      ok: true,
      payment: {
        method: "CARD",
        amountCents: 0,
        stripeStatus: result.authorizedId
          ? "awaiting_tip_selection_or_timeout"
          : "authorization_missing",
      },
      billing: {
        finalFareCents: result.receipt.finalAmountCents,
        collectedAmountCents: 0,
        outstandingAmountCents: result.receipt.finalAmountCents,
        note: result.authorizedId
          ? "Ride completed. Final capture will happen after tip selection or tip-window timeout."
          : "Ride completed, but no prior authorization was found. Final charge fallback will be required.",
      },
    });
  } catch (error) {
    console.error("Error completing ride:", error);
    return res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Failed to complete ride.",
    });
  }
}
