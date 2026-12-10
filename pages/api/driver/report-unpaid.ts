import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { sendEmail } from "@/lib/email";
import {
  BookingStatus,
  NotificationType,
  PaymentType,
  RidePaymentStatus,
  RideStatus,
  TransactionStatus,
  UserRole,
} from "@prisma/client";
import { guardMembership } from "@/lib/guardMembership";
import { stripe } from "@/lib/stripe";

type ApiResponse =
  | { ok: true; paymentIntentId: string; chargedCents: number; currency: string }
  | { ok: false; error: string };

type Body = {
  rideId?: string;
  reason?: "RIDER_REFUSED_CASH" | "RIDER_NO_CASH" | "OTHER";
  note?: string;
};

const REPORT_WINDOW_MS = 10 * 60 * 1000;
const PLATFORM_FEE_BPS = 1000;

function asMessage(err: unknown) {
  return err instanceof Error ? err.message : typeof err === "string" ? err : "Unknown error";
}

function isValidReason(v: unknown): v is NonNullable<Body["reason"]> {
  return v === "RIDER_REFUSED_CASH" || v === "RIDER_NO_CASH" || v === "OTHER";
}

function clampCents(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return Math.max(0, Math.round(v));
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return Math.max(0, Math.round(n));
  }
  return null;
}

function escapeHtml(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function moneyFromCents(cents: number) {
  return (Math.max(0, Math.round(cents)) / 100).toFixed(2);
}

function getAppUrl() {
  const raw = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL;

  if (raw && raw.trim()) return raw.replace(/\/$/, "");

  const vercel = process.env.VERCEL_URL;
  if (vercel && vercel.trim()) return `https://${vercel.replace(/\/$/, "")}`;

  return "http://localhost:3000";
}

function computeDriverSplit(collectedAmountCents: number) {
  const grossAmountCents = Math.max(0, Math.round(collectedAmountCents));
  const serviceFeeCents = Math.round(grossAmountCents * (PLATFORM_FEE_BPS / 10000));
  const netAmountCents = Math.max(0, grossAmountCents - serviceFeeCents);

  return { grossAmountCents, serviceFeeCents, netAmountCents };
}

async function sendFallbackChargeAlertEmailSafe(args: {
  riderEmail: string;
  riderName?: string | null;
  driverName?: string | null;
  ride: {
    id: string;
    originCity: string;
    destinationCity: string;
    departureTime: Date | string;
  };
  bookingId: string;
  amountCents: number;
  note?: string | null;
}) {
  try {
    const amount = moneyFromCents(args.amountCents);
    const departure =
      args.ride.departureTime instanceof Date
        ? args.ride.departureTime.toLocaleString()
        : String(args.ride.departureTime);

    const disputeUrl = `${getAppUrl()}/rider/disputes/${encodeURIComponent(
      args.bookingId
    )}`;

    const subject = "Cash ride updated to card charge";

    const html = `
      <div style="font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:640px;margin:0 auto;padding:16px;">
        <h2 style="margin:0 0 12px;font-size:20px;color:#0f172a;">Cash ride updated to card charge</h2>

        <p style="margin:0 0 12px;font-size:14px;color:#475569;">
          Hi${args.riderName ? ` ${escapeHtml(args.riderName)}` : ""}, your driver reported that cash was not received for this ride.
        </p>

        <div style="border:1px solid #e2e8f0;border-radius:12px;padding:14px;background:#fff;margin-bottom:12px;">
          <div style="font-size:14px;font-weight:700;color:#0f172a;margin-bottom:6px;">
            ${escapeHtml(args.ride.originCity)} → ${escapeHtml(args.ride.destinationCity)}
          </div>
          <div style="font-size:12px;color:#64748b;margin-bottom:10px;">
            Scheduled departure: ${escapeHtml(departure)}
          </div>
          <div style="font-size:14px;color:#0f172a;">
            Your backup card was charged <b>$${escapeHtml(amount)}</b>.
          </div>
          ${
            args.driverName
              ? `<div style="margin-top:8px;font-size:12px;color:#64748b;">Driver: ${escapeHtml(args.driverName)}</div>`
              : ""
          }
          ${
            args.note?.trim()
              ? `<div style="margin-top:8px;font-size:12px;color:#64748b;">Driver note: ${escapeHtml(args.note.trim())}</div>`
              : ""
          }
          <div style="margin-top:8px;font-size:11px;color:#94a3b8;">Ride ID: ${escapeHtml(args.ride.id)}</div>
        </div>

        <p style="margin:0 0 12px;font-size:12px;color:#64748b;">
          If this is incorrect, you can dispute the charge below.
        </p>

        <p style="margin:0 0 14px;">
          <a href="${escapeHtml(disputeUrl)}"
             style="background:#2563eb;color:white;padding:10px 16px;text-decoration:none;border-radius:8px;display:inline-block;font-weight:600;font-size:14px;">
            Dispute this charge
          </a>
        </p>

        <p style="margin:0;font-size:12px;color:#94a3b8;word-break:break-all;">
          ${escapeHtml(disputeUrl)}
        </p>
      </div>
    `;

    const text = [
      "Cash ride updated to card charge",
      "",
      args.riderName ? `Hi ${args.riderName},` : "Hello,",
      "",
      "Your driver reported that cash was not received for this ride.",
      `Backup card charged: $${amount}`,
      `Route: ${args.ride.originCity} -> ${args.ride.destinationCity}`,
      `Departure: ${departure}`,
      args.driverName ? `Driver: ${args.driverName}` : "",
      args.note?.trim() ? `Driver note: ${args.note.trim()}` : "",
      `Ride ID: ${args.ride.id}`,
      "",
      `Dispute this charge: ${disputeUrl}`,
    ]
      .filter(Boolean)
      .join("\n");

    await sendEmail({
      to: args.riderEmail,
      subject,
      html,
      text,
    });
  } catch (err) {
    console.error("[fallback-charge-email] failed:", err);
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse<ApiResponse>) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  try {
    const session = await getServerSession(req, res, authOptions);
    const user = session?.user as { id?: unknown; role?: unknown } | undefined;

    if (!user?.id) {
      return res.status(401).json({ ok: false, error: "Not authenticated" });
    }

    if (user.role !== UserRole.DRIVER) {
      return res.status(403).json({ ok: false, error: "Only drivers can report unpaid rides." });
    }

    const driverId = String(user.id);

    const gate = await guardMembership({
      userId: driverId,
      role: UserRole.DRIVER,
      allowTrial: true,
    });

    if (!gate.ok) {
      return res.status(403).json({ ok: false, error: gate.error || "Membership required." });
    }

    const body = (req.body ?? {}) as Body;

    const rideId = typeof body.rideId === "string" ? body.rideId.trim() : "";
    if (!rideId) {
      return res.status(400).json({ ok: false, error: "rideId is required" });
    }

    if (!isValidReason(body.reason)) {
      return res.status(400).json({ ok: false, error: "reason is required" });
    }

    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : "";
    const reason = body.reason;

    const ride = await prisma.ride.findFirst({
      where: { id: rideId, driverId },
      select: {
        id: true,
        status: true,
        tripCompletedAt: true,
        totalPriceCents: true,
        departureTime: true,
        originCity: true,
        destinationCity: true,
        rider: {
          select: {
            id: true,
            email: true,
            name: true,
            stripeCustomerId: true,
            stripeDefaultPaymentId: true,
          },
        },
        driver: {
          select: {
            id: true,
            name: true,
          },
        },
        bookings: {
          where: { status: { in: [BookingStatus.ACCEPTED, BookingStatus.COMPLETED] } },
          take: 1,
          orderBy: { createdAt: "desc" },
          select: {
            id: true,
            riderId: true,
            paymentType: true,
            baseAmountCents: true,
            finalAmountCents: true,
            currency: true,
          },
        },
      },
    });

    if (!ride) {
      return res.status(404).json({ ok: false, error: "Ride not found for this driver." });
    }

    if (ride.status !== RideStatus.COMPLETED) {
      return res.status(400).json({ ok: false, error: "Ride must be COMPLETED." });
    }

    if (!ride.tripCompletedAt) {
      return res.status(400).json({ ok: false, error: "Ride missing tripCompletedAt." });
    }

    const completedMs = new Date(ride.tripCompletedAt).getTime();
    if (!Number.isFinite(completedMs)) {
      return res.status(400).json({ ok: false, error: "Invalid tripCompletedAt." });
    }

    const ageMs = Date.now() - completedMs;
    if (ageMs < 0 || ageMs > REPORT_WINDOW_MS) {
      return res.status(400).json({
        ok: false,
        error: "Unpaid can only be reported within 10 minutes of completion.",
      });
    }

    const booking = ride.bookings[0] ?? null;
    if (!booking?.id || !booking.riderId) {
      return res.status(400).json({ ok: false, error: "Booking/rider not found." });
    }

    if ((booking.paymentType ?? PaymentType.CARD) !== PaymentType.CASH) {
      return res.status(400).json({ ok: false, error: "Unpaid report is only valid for CASH rides." });
    }

    const fareBaseline =
      clampCents(booking.baseAmountCents) ??
      clampCents(booking.finalAmountCents) ??
      clampCents(ride.totalPriceCents) ??
      0;

    const chargeCents = Math.max(0, Math.round(fareBaseline));

    if (chargeCents < 50) {
      return res.status(400).json({ ok: false, error: "Missing/invalid fare amount." });
    }

    const rider = ride.rider;
    if (!rider?.id) {
      return res.status(400).json({ ok: false, error: "Missing rider on ride." });
    }

    // The ride and booking must belong to the same rider.
    if (rider.id !== booking.riderId) {
      return res.status(409).json({
        ok: false,
        error:
          "Ride and booking rider identities do not match. Manual review is required.",
      });
    }

    // Do not create a fallback charge when another
    // potentially collectible card payment already exists.
    const conflictingCardPayment =
      await prisma.ridePayment.findFirst({
        where: {
          rideId: ride.id,
          paymentType: PaymentType.CARD,
          OR: [
            { capturedAt: { not: null } },
            { stripePaymentIntentId: { not: null } },
            {
              status: {
                in: [
                  RidePaymentStatus.AUTHORIZED,
                  RidePaymentStatus.PENDING,
                  RidePaymentStatus.SUCCEEDED,
                ],
              },
            },
          ],
        },
        select: {
          id: true,
        },
      });

    if (conflictingCardPayment) {
      return res.status(409).json({
        ok: false,
        error:
          "A card payment already exists for this ride. Manual reconciliation is required before another charge.",
      });
    }

    const customerId = rider.stripeCustomerId ?? null;
    if (!customerId) {
      return res.status(409).json({
        ok: false,
        error: "Rider has no backup card on file. Cannot charge.",
      });
    }

    let defaultPm: string | null = rider.stripeDefaultPaymentId ?? null;

    if (!defaultPm) {
      const customer = await stripe.customers.retrieve(customerId);
      if (!customer || (customer as { deleted?: boolean }).deleted) {
        return res.status(409).json({ ok: false, error: "Billing customer missing." });
      }

      defaultPm =
        ((customer as { invoice_settings?: { default_payment_method?: string | null } })
          .invoice_settings?.default_payment_method as string | null) ?? null;
    }

    if (!defaultPm) {
      return res.status(409).json({
        ok: false,
        error: "Rider has no default payment method. Cannot charge.",
      });
    }

    const now = new Date();

    const fallbackIdempotencyKey =
      `fallback_card:${ride.id}:${rider.id}`;

    let piId = "";
    let piStatus = "";
    let latestChargeId: string | null = null;

    try {
      const pi = await stripe.paymentIntents.create(
        {
          amount: chargeCents,
          currency: "usd",
          customer: customerId,
          payment_method: defaultPm,
          off_session: true,
          confirm: true,
          description: "Unpaid cash ride (backup card charge)",
          metadata: {
            rideId: ride.id,
            bookingId: booking.id,
            driverId,
            reason,
            note: note ?? "",
          },
        },
        {
          idempotencyKey: fallbackIdempotencyKey,
        }
      );

      piId = pi.id;
      piStatus = String(pi.status ?? "");
      latestChargeId =
        typeof pi.latest_charge === "string"
          ? pi.latest_charge
          : (pi.latest_charge as { id?: string } | null)?.id ?? null;
          // Never record a successful payment until Stripe
          // confirms the exact amount was collected.
          if (
            pi.status !== "succeeded" ||
            pi.amount_received !== chargeCents ||
            pi.currency.toLowerCase() !== "usd" ||
            !latestChargeId
          ) {
            console.error(
              "[report-unpaid] Stripe payment requires reconciliation:",
              {
                rideId: ride.id,
                paymentIntentId: pi.id,
                stripeStatus: pi.status,
                expectedAmountCents: chargeCents,
                receivedAmountCents: pi.amount_received,
              }
            );

            return res.status(409).json({
              ok: false,
              error:
                "Card payment could not be confirmed. Manual reconciliation is required before another charge.",
            });
          }
    } catch (e: unknown) {
      const msg =
        typeof e === "object" &&
        e !== null &&
        "message" in e &&
        typeof (e as { message?: unknown }).message === "string"
          ? String((e as { message: string }).message)
          : "Card charge failed.";

      return res.status(402).json({ ok: false, error: msg });
    }

    const existingRidePayment = await prisma.ridePayment.findFirst({
      where: {
        rideId: ride.id,
        riderId: rider.id,
        paymentType: PaymentType.CARD,
        provider: "STRIPE",
        OR: [
          ...(piId ? [{ stripePaymentIntentId: piId }] : []),
          ...(latestChargeId ? [{ stripeChargeId: latestChargeId }] : []),
        ],
      },
      select: { id: true },
    });

    const transactionSplit = computeDriverSplit(chargeCents);

    await prisma.$transaction(async (tx) => {
      await tx.booking.update({
        where: { id: booking.id },
        data: {
          cashNotPaidAt: now,
          cashNotPaidByUserId: driverId,
          cashNotPaidNote: note || null,
          cashNotPaidReportedById: driverId,
          cashNotPaidReason: reason,
          cashDiscountRevokedAt: now,
          cashDiscountRevokedReason: `Driver reported unpaid cash (${reason})`,
          fallbackCardChargedAt: now,
          stripePaymentIntentId: piId,
          stripePaymentIntentStatus: piStatus || "unknown",
          paymentType: PaymentType.CARD,
          cashDiscountBps: 0,
          discountCents: 0,
          baseAmountCents: chargeCents,
          finalAmountCents: chargeCents,
          currency: "USD",
        },
      });

      if (existingRidePayment) {
        await tx.ridePayment.update({
          where: { id: existingRidePayment.id },
          data: {
            amountCents: chargeCents,
            currency: "usd",
            status: RidePaymentStatus.SUCCEEDED,
            provider: "STRIPE",
            paymentType: PaymentType.CARD,
            baseAmountCents: chargeCents,
            discountCents: 0,
            finalAmountCents: chargeCents,
            capturedAt: now,
            stripePaymentIntentId: piId,
            stripeChargeId: latestChargeId,
            stripeCustomerId: customerId,
          },
        });
      } else {
        await tx.ridePayment.create({
          data: {
            rideId: ride.id,
            riderId: rider.id,
            amountCents: chargeCents,
            currency: "usd",
            status: RidePaymentStatus.SUCCEEDED,
            provider: "STRIPE",
            paymentType: PaymentType.CARD,
            baseAmountCents: chargeCents,
            discountCents: 0,
            finalAmountCents: chargeCents,
            capturedAt: now,
            stripePaymentIntentId: piId,
            stripeChargeId: latestChargeId,
            stripeCustomerId: customerId,
            idempotencyKey: fallbackIdempotencyKey,
          },
        });
      }

      const existingTransaction = await tx.transaction.findFirst({
        where: {
          rideId: ride.id,
          driverId,
        },
        select: { id: true },
      });

      if (existingTransaction) {
        await tx.transaction.update({
          where: { id: existingTransaction.id },
          data: {
            grossAmountCents: transactionSplit.grossAmountCents,
            serviceFeeCents: transactionSplit.serviceFeeCents,
            netAmountCents: transactionSplit.netAmountCents,
            status: TransactionStatus.COMPLETED,
          },
        });
      } else {
        await tx.transaction.create({
          data: {
            rideId: ride.id,
            driverId,
            grossAmountCents: transactionSplit.grossAmountCents,
            serviceFeeCents: transactionSplit.serviceFeeCents,
            netAmountCents: transactionSplit.netAmountCents,
            status: TransactionStatus.COMPLETED,
          },
        });
      }
    });

    await prisma.notification.create({
      data: {
        userId: rider.id,
        rideId: ride.id,
        bookingId: booking.id,
        type: NotificationType.CASH_UNPAID_FALLBACK_CHARGED,
        title: "Cash ride updated to card charge",
        message: `Your driver reported that cash was not received for this ride. Your backup card was charged $${moneyFromCents(
          chargeCents
        )}. If this is incorrect, you can dispute the charge.`,
        metadata: {
          amountCents: chargeCents,
          originalPaymentType: "CASH",
          finalPaymentType: "CARD",
          driverId,
          reason,
          note: note || null,
          fallbackChargedAt: now.toISOString(),
        },
      },
    });

    if (rider.email) {
      void sendFallbackChargeAlertEmailSafe({
        riderEmail: rider.email,
        riderName: rider.name,
        driverName: ride.driver?.name ?? null,
        ride: {
          id: ride.id,
          originCity: ride.originCity,
          destinationCity: ride.destinationCity,
          departureTime: ride.departureTime,
        },
        bookingId: booking.id,
        amountCents: chargeCents,
        note,
      });
    }

    return res.status(200).json({
      ok: true,
      paymentIntentId: piId,
      chargedCents: chargeCents,
      currency: "usd",
    });
  } catch (err) {
    console.error("[driver/report-unpaid] error:", err);
    return res.status(500).json({ ok: false, error: asMessage(err) });
  }
}