// pages/api/driver/book-ride.ts

import type { NextApiRequest, NextApiResponse } from "next";
import { getDriverRouteUser, prepareDriverRoute } from "@/lib/mobile/driverRouteAuth";
import {
  BookingStatus,
  PaymentType,
  RidePaymentStatus,
  RideStatus,
  UserRole,
  type Prisma,
} from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { guardMembership } from "@/lib/guardMembership";
import {
  computeRideAuthorizedCents,
  RIDE_AUTHORIZATION_MODEL,
} from "@/lib/payments/rideAuthorizationPolicy";

type Resp =
  | {
      ok: true;
      rideId: string;
      bookingId: string;
      conversationId: string;
      presetMessage: string;
      payment?: {
        method: "CARD" | "CASH";
        authorizedAmountCents?: number;
        stripeStatus?: string;
      };
    }
  | {
      ok: false;
      error: string;
    };

type BookRideBody = {
  rideId?: string;
};

function firstName(value: string | null | undefined, fallback: string) {
  return value?.trim().split(/\s+/)[0] || fallback;
}

const AUTH_RECHECK_AFTER_MS = 4 * 24 * 60 * 60 * 1000;
const stripeRequestOptions = { timeout: 5000, maxNetworkRetries: 0 };

function asMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "Unknown error";
}

function clampInt(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : NaN;

  if (!Number.isFinite(n)) return null;

  return Math.max(0, Math.round(n));
}

function getStripeErrorCode(err: unknown): string | null {
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof (err as { code?: unknown }).code === "string"
  ) {
    return (err as { code: string }).code;
  }

  return null;
}

async function getDefaultPaymentMethodForUser(tx: Prisma.TransactionClient, userId: string) {
  const user = await tx.user.findUnique({
    where: {
      id: userId,
    },
    select: {
      id: true,
      stripeCustomerId: true,
      stripeDefaultPaymentId: true,
    },
  });

  if (!user?.stripeCustomerId) {
    return null;
  }

  const dbPm = await tx.paymentMethod.findFirst({
    where: {
      userId,
      isDefault: true,
      stripePaymentMethodId: {
        not: null,
      },
    },
    orderBy: {
      updatedAt: "desc",
    },
    select: {
      id: true,
      stripePaymentMethodId: true,
    },
  });

  if (dbPm?.stripePaymentMethodId) {
    return {
      customerId: user.stripeCustomerId,
      paymentMethodId: dbPm.id,
      stripePaymentMethodId: dbPm.stripePaymentMethodId,
    };
  }

  if (user.stripeDefaultPaymentId) {
    return {
      customerId: user.stripeCustomerId,
      paymentMethodId: null as string | null,
      stripePaymentMethodId: user.stripeDefaultPaymentId,
    };
  }

  return null;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<Resp>
) {
  if (prepareDriverRoute(req, res)) return;

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");

    return res.status(405).json({
      ok: false,
      error: "Method not allowed",
    });
  }

  let createdAuthorizationId: string | null = null;
  try {
    const user = await getDriverRouteUser(req, res);

    const driverId =
      typeof user?.id === "string"
        ? user.id
        : undefined;

    if (!driverId) {
      return res.status(401).json({
        ok: false,
        error: "Not authenticated",
      });
    }

    if (user?.role !== UserRole.DRIVER) {
      return res.status(403).json({
        ok: false,
        error: "Only drivers can book rides.",
      });
    }

    const profile =
      await prisma.driverProfile.findUnique({
        where: {
          userId: driverId,
        },
        select: {
          verificationStatus: true,
        },
      });

    if (!profile) {
      return res.status(403).json({
        ok: false,
        error:
          "Driver profile missing. Complete driver setup first.",
      });
    }

    if (
      profile.verificationStatus !==
      "APPROVED"
    ) {
      return res.status(403).json({
        ok: false,
        error: `Driver verification required to book rides. Status: ${profile.verificationStatus}`,
      });
    }

    const gate = await guardMembership({
      userId: driverId,
      role: UserRole.DRIVER,
      allowTrial: true,
    });

    if (!gate.ok) {
      return res.status(403).json({
        ok: false,
        error:
          gate.error ||
          "Membership required.",
      });
    }

    const driverUser = await prisma.user.findUnique({
      where: { id: driverId }, select: { name: true },
    });

    const body =
      (req.body ?? {}) as BookRideBody;

    const rideId =
      typeof body.rideId === "string"
        ? body.rideId.trim()
        : "";

    if (!rideId) {
      return res.status(400).json({
        ok: false,
        error: "rideId is required",
      });
    }

    // Cancellation and meter start lock this same Ride row. Keep the lock
    // through Stripe authorization, payment persistence, and acceptance commit.
    const result = await prisma.$transaction(async (tx) => {
      const reply = (status: number, body: Resp) => ({ status, body });
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Ride" WHERE "id" = ${rideId} FOR UPDATE
      `;
      if (!locked.length) return reply(404, { ok: false, error: "Ride not found." });

      // Prevent drivers from accepting another ride
      // while they already have an active ride.
      const activeRide = await tx.ride.findFirst({
        where: {
          driverId,
          status: {
            in: [
              RideStatus.ACCEPTED,
              RideStatus.IN_ROUTE,
            ],
          },
          NOT: {
            id: rideId,
          },
        },
        select: {
          id: true,
        },
      });

      if (activeRide) {
        return reply(409, {
          ok: false,
          error:
            "You already have an active ride. Complete it before accepting a new one.",
        });
      }

      const ride =
        await tx.ride.findUnique({
          where: {
            id: rideId,
          },
          include: {
            bookings: {
              where: {
                OR: [
                  {
                    status: BookingStatus.PENDING,
                    ride: {
                      status: RideStatus.OPEN,
                    },
                  },
                  {
                    status: BookingStatus.ACCEPTED,
                    ride: {
                      status: RideStatus.ACCEPTED,
                      driverId,
                    },
                  },
                ],
              },
              orderBy: {
                createdAt: "asc",
              },
              take: 1,
              include: {
                rider: {
                  select: {
                    id: true,
                    email: true,
                    name: true,
                  },
                },
              },
            },
          },
        });

      if (!ride) {
        return reply(404, {
          ok: false,
          error: "Ride not found.",
        });
      }

      if (
        ride.driverId &&
        ride.driverId !== driverId
      ) {
        return reply(409, {
          ok: false,
          error:
            "Ride is already booked by another driver.",
        });
      }

      if (ride.tripStartedAt || ride.tripCompletedAt) {
        return reply(409, { ok: false, error: "Ride meter already started or completed." });
      }

      if (
        ride.status !== RideStatus.OPEN &&
        !(
          ride.status === RideStatus.ACCEPTED &&
          ride.driverId === driverId
        )
      ) {
        return reply(400, {
          ok: false,
          error: `Ride must be OPEN to be booked (current: ${ride.status}).`,
        });
      }

      const booking =
        ride.bookings[0] ?? null;

      if (!booking) {
        return reply(400, {
          ok: false,
          error:
            "No pending booking found for this ride.",
        });
      }

      const riderId =
        booking.riderId
          ? String(booking.riderId)
          : "";

      if (!riderId) {
        return reply(400, {
          ok: false,
          error:
            "Booking is missing riderId.",
        });
      }

      const paymentType =
        (booking.paymentType ??
          PaymentType.CARD) as PaymentType;

      const estimatedFareCents =
        clampInt(booking.finalAmountCents) ??
        clampInt(ride.totalPriceCents) ??
        0;

      if (estimatedFareCents < 50) {
        return reply(400, {
          ok: false,
          error:
            "Estimated fare is missing or too small to authorize.",
        });
      }

      let paymentResponse:
        | {
            method: "CARD" | "CASH";
            authorizedAmountCents?: number;
            stripeStatus?: string;
          }
        | undefined;

      if (paymentType === PaymentType.CARD) {
        const authorizationIdempotencyKey =
          `ride_auth:${ride.id}:${riderId}`;

        // Include potentially conflicting legacy Stripe
        // records instead of silently selecting the newest.
        const existingPayments =
          await tx.ridePayment.findMany({
            where: {
              rideId: ride.id,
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
              status: true,
              capturedAt: true,
              amountCents: true,
              stripePaymentIntentId: true,
            },
          });

        if (existingPayments.length > 1) {
          return reply(409, {
            ok: false,
            error:
              "Multiple card payment records exist for this ride. Manual reconciliation is required.",
          });
        }

        const existingAuthorized =
          existingPayments[0] ?? null;

        if (existingAuthorized) {
          // Never replace a captured, successful, or
          // otherwise ambiguous payment automatically.
          if (
            existingAuthorized.riderId !== riderId ||
            existingAuthorized.provider !== "STRIPE" ||
            existingAuthorized.paymentType !==
              PaymentType.CARD ||
            existingAuthorized.capturedAt !== null ||
            !existingAuthorized.stripePaymentIntentId ||
            (
              existingAuthorized.status !==
                RidePaymentStatus.AUTHORIZED &&
              existingAuthorized.status !==
                RidePaymentStatus.PENDING
            )
          ) {
            return reply(409, {
              ok: false,
              error:
                "Existing ride payment requires reconciliation before another authorization.",
            });
          }

          try {
            const existingPi =
              await stripe.paymentIntents.retrieve(
                existingAuthorized.stripePaymentIntentId,
                {},
                stripeRequestOptions
              );

            // Verify that the existing authorization
            // belongs to this specific ride and booking.
            if (
              existingPi.metadata.rideId !== ride.id ||
              existingPi.metadata.bookingId !== booking.id ||
              existingPi.metadata.riderId !== riderId ||
              (existingPi.metadata.driverId && existingPi.metadata.driverId !== driverId) ||
              existingPi.capture_method !== "manual" ||
              existingPi.currency.toLowerCase() !== "usd"
            ) {
              return reply(409, {
                ok: false,
                error:
                  "Existing Stripe authorization identity does not match this booking. Manual review is required.",
              });
            }

            if (existingPi.status !== "requires_capture") {
              console.warn(
                "[book-ride] Existing authorization is not capturable:",
                {
                  rideId: ride.id,
                  paymentIntentId: existingPi.id,
                  stripeStatus: existingPi.status,
                }
              );

              return reply(409, {
                ok: false,
                error:
                  `Existing card authorization requires review (Stripe status: ${existingPi.status}).`,
              });
            }

            if (
              existingPi.amount_capturable !==
              existingAuthorized.amountCents
            ) {
              return reply(409, {
                ok: false,
                error:
                  "Stripe authorization amount differs from the recorded amount. Manual reconciliation is required.",
              });
            }

            paymentResponse = {
              method: "CARD",
              authorizedAmountCents:
                existingAuthorized.amountCents,
              stripeStatus: existingPi.status,
            };
          } catch (err) {
            console.error(
              "[book-ride] Unable to verify existing authorization:",
              err
            );

            return reply(502, {
              ok: false,
              error:
                "Unable to verify the rider's existing card authorization.",
            });
          }
        } else {
          const pm =
            await getDefaultPaymentMethodForUser(tx, riderId);

          if (
            !pm?.customerId ||
            !pm.stripePaymentMethodId
          ) {
            return reply(402, {
              ok: false,
              error:
                "Rider has no default card available for authorization.",
            });
          }

          // Apply the shared 50% ride authorization policy.
          const authorizedAmountCents =
            computeRideAuthorizedCents(estimatedFareCents);

          const createdPi =
            await stripe.paymentIntents.create(
              {
                amount: authorizedAmountCents,
                currency: "usd",
                customer: pm.customerId,
                payment_method: pm.stripePaymentMethodId,
                confirm: true,
                off_session: true,
                capture_method: "manual",
                metadata: {
                  kind: "ride_authorization",
                  rideId: ride.id,
                  bookingId: booking.id,
                  riderId,
                  driverId,
                  estimatedCents: String(estimatedFareCents),
                  authorizedCents: String(authorizedAmountCents),
                  bufferCents: String(
                    authorizedAmountCents - estimatedFareCents
                  ),
                  authModel: RIDE_AUTHORIZATION_MODEL,
                },
              },
              {
                ...stripeRequestOptions,
                idempotencyKey:
                  authorizationIdempotencyKey,
              }
            );

          createdAuthorizationId = createdPi.id;

          // Retrieve the current Stripe state rather
          // than relying on a potentially replayed
          // idempotent creation response.
          const pi =
            await stripe.paymentIntents.retrieve(
              createdPi.id,
              {},
              stripeRequestOptions
            );

          if (
            pi.status !== "requires_capture" ||
            pi.capture_method !== "manual" ||
            pi.amount_capturable !== authorizedAmountCents ||
            pi.currency.toLowerCase() !== "usd" ||
            pi.metadata.rideId !== ride.id ||
            pi.metadata.bookingId !== booking.id ||
            pi.metadata.riderId !== riderId ||
            (pi.metadata.driverId && pi.metadata.driverId !== driverId)
          ) {
            return reply(402, {
              ok: false,
              error:
                `Card authorization could not be verified (status: ${pi.status}).`,
            });
          }

          await tx.ridePayment.create({
            data: {
              rideId: ride.id,
              riderId,
              amountCents: authorizedAmountCents,
              currency: "usd",
              status: RidePaymentStatus.AUTHORIZED,
              provider: "STRIPE",
              paymentType: PaymentType.CARD,
              paymentMethodId: pm.paymentMethodId,
              stripePaymentIntentId: pi.id,
              baseAmountCents: estimatedFareCents,
              discountCents: 0,
              finalAmountCents: estimatedFareCents,
              authorizedAt: new Date(),
              idempotencyKey:
                authorizationIdempotencyKey,
            } as any,
          });

          paymentResponse = {
            method: "CARD",
            authorizedAmountCents,
            stripeStatus: pi.status,
          };
        }
      } else {
        paymentResponse = {
          method: "CASH",
        };
      }


      /*
       * Only mark the ride ACCEPTED after CARD payment
       * preparation succeeds. CASH can proceed immediately.
       */

      // Atomically verify that this ride is still
      // available to the requesting driver.
      const rideClaim = await tx.ride.updateMany({
        where: {
          id: ride.id,
          OR: [
            {
              status: RideStatus.OPEN,
              OR: [
                { driverId: null },
                { driverId },
              ],
            },
            {
              status: RideStatus.ACCEPTED,
              driverId,
            },
          ],
        },
        data: {
          driverId,
          status: RideStatus.ACCEPTED,
        },
      });

      if (rideClaim.count !== 1) {
        throw new Error("RIDE_ACCEPTANCE_CONFLICT");
      }

      // Verify that the booking still belongs to
      // the same ride and rider.
      const bookingClaim =
        await tx.booking.updateMany({
          where: {
            id: booking.id,
            rideId: ride.id,
            riderId,
            status: {
              in: [
                BookingStatus.PENDING,
                BookingStatus.ACCEPTED,
              ],
            },
          },
          data: {
            status: BookingStatus.ACCEPTED,
          },
        });

      if (bookingClaim.count !== 1) {
        throw new Error("BOOKING_ACCEPTANCE_CONFLICT");
      }

      const conversation = await tx.conversation.upsert({
        where: {
          bookingId: booking.id,
        },
        update: {},
        create: {
          rideId: ride.id,
          driverId,
          riderId,
          bookingId: booking.id,
        },
        select: {
          id: true,
        },
      });

      return reply(200, {
        ok: true,
        rideId: ride.id,
        bookingId: booking.id,
        conversationId: conversation.id,
        presetMessage: `Hi ${firstName(booking.rider?.name, "there")}, this is ${firstName(driverUser?.name, "your driver")}. I will be at your location in 10 minutes.`,
        ...(paymentResponse
          ? {
              payment:
                paymentResponse,
            }
          : {}),
      });
    }, { maxWait: 5000, timeout: 25000 });

    // Do not send a success response until the database commit succeeds.
    return res.status(result.status).json(result.body);
  } catch (err) {
    if (createdAuthorizationId) {
      console.error("[book-ride] Stripe authorization may require reconciliation", {
        paymentIntentId: createdAuthorizationId,
      });
    }
    if (err instanceof Error && ["RIDE_ACCEPTANCE_CONFLICT", "BOOKING_ACCEPTANCE_CONFLICT"].includes(err.message)) {
      return res.status(409).json({ ok: false, error: "This ride or booking is no longer available to accept." });
    }
    console.error(
      "[book-ride] error:",
      err
    );

    return res.status(500).json({
      ok: false,
      error:
        asMessage(err) ||
        "Server error",
    });
  }
}