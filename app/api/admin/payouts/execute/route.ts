// OATH: Clean replacement file
// FILE: app/api/admin/payouts/execute/route.ts

import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { UserRole, PayoutStatus } from "@prisma/client";

import { authOptions } from "@/pages/api/auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { stripe } from "@/lib/stripe";
import { sendEmail } from "@/lib/email";
import { buildDriverPayoutView } from "@/lib/payouts/buildDriverPayoutView";
import { lockDriverPayoutPlan, cancellationPayoutEnabled } from "@/lib/payouts/cancellationPayoutPlan";
import { verifyCancellationPayoutAllocation } from "@/lib/payments/collectCardCancellationFee";

type SessionUser = {
  id?: string | null;
  role?: UserRole | string | null;
};

type ExecutePayoutBody = {
  payoutId?: string;
  expectedAmountCents?: number;
  confirmed?: boolean;
};

function asCleanString(v: unknown) {
  return typeof v === "string" ? v.trim() : "";
}

function getErrorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message;
  return "Internal server error";
}

function formatMoney(cents: number, currency = "USD") {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
  }).format((Number.isFinite(cents) ? cents : 0) / 100);
}

function formatWeekLabel(start?: Date | null, end?: Date | null, key?: string | null) {
  if (start && end) {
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

  return key || "Selected payout week";
}

async function sendPayoutSuccessEmail(args: {
  to: string;
  driverName: string | null;
  amountCents: number;
  currency: string;
  payoutWeekKey: string | null;
  payoutWeekStart: Date | null;
  payoutWeekEnd: Date | null;
  transferId: string;
  externalBankName: string | null;
  externalBankLast4: string | null;
}) {
  const amount = formatMoney(args.amountCents, args.currency || "USD");
  const weekLabel = formatWeekLabel(
    args.payoutWeekStart,
    args.payoutWeekEnd,
    args.payoutWeekKey
  );

  const bankLine =
    args.externalBankName || args.externalBankLast4
      ? `${args.externalBankName || "Bank"} / last4 ${args.externalBankLast4 || "—"}`
      : "Your connected payout destination";

  const greeting = args.driverName?.trim() ? `Hi ${args.driverName.trim()},` : "Hi,";

  const subject = `Payout sent • ${amount}`;

  const html = `
    <div style="font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 640px; margin: 0 auto; padding: 16px;">
      <h2 style="margin: 0 0 10px; font-size: 20px; color:#0f172a;">Payout sent</h2>

      <p style="margin: 0 0 14px; font-size: 14px; color:#475569;">
        ${greeting}
      </p>

      <p style="margin: 0 0 14px; font-size: 14px; color:#475569;">
        Your payout has been sent successfully.
      </p>

      <div style="border-radius:14px; border:1px solid #e2e8f0; padding:16px; background:#ffffff; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; gap:10px; margin:6px 0; font-size:14px; color:#334155;">
          <div>Amount</div>
          <div style="font-weight:700; color:#0f172a;">${amount}</div>
        </div>
        <div style="display:flex; justify-content:space-between; gap:10px; margin:6px 0; font-size:14px; color:#334155;">
          <div>Payout week</div>
          <div style="font-weight:700; color:#0f172a;">${weekLabel}</div>
        </div>
        <div style="display:flex; justify-content:space-between; gap:10px; margin:6px 0; font-size:14px; color:#334155;">
          <div>Transfer reference</div>
          <div style="font-weight:700; color:#0f172a;">${args.transferId}</div>
        </div>
        <div style="display:flex; justify-content:space-between; gap:10px; margin:6px 0; font-size:14px; color:#334155;">
          <div>Payout destination</div>
          <div style="font-weight:700; color:#0f172a;">${bankLine}</div>
        </div>
      </div>

      <p style="margin: 0; font-size: 12px; color:#64748b;">
        Stripe dashboard balances and activity can take a short moment to refresh after payout submission.
      </p>
    </div>
  `;

  const text = [
    subject,
    "",
    greeting,
    "",
    "Your payout has been sent successfully.",
    `Amount: ${amount}`,
    `Payout week: ${weekLabel}`,
    `Transfer reference: ${args.transferId}`,
    `Payout destination: ${bankLine}`,
    "",
    "Stripe dashboard balances and activity can take a short moment to refresh after payout submission.",
  ].join("\n");

  return sendEmail({
    to: args.to,
    subject,
    html,
    text,
  });
}

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions);
    const user = session?.user as SessionUser | undefined;

    const adminId = typeof user?.id === "string" ? user.id.trim() : "";
    if (!adminId) {
      return NextResponse.json(
        { ok: false, error: "Not authenticated" },
        { status: 401 }
      );
    }

    if (user?.role !== UserRole.ADMIN) {
      return NextResponse.json(
        { ok: false, error: "Only admins can execute payouts." },
        { status: 403 }
      );
    }

    const body = (await req.json().catch(() => ({}))) as ExecutePayoutBody;
    const payoutId = asCleanString(body.payoutId);

    if (!payoutId) {
      return NextResponse.json(
        { ok: false, error: "payoutId is required." },
        { status: 400 }
      );
    }

    const payout = await prisma.payout.findUnique({
      where: { id: payoutId },
      select: {
        id: true,
        driverId: true,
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
        updatedAt: true,
        executedAt: true,
        failureReason: true,
        driver: {
          select: {
            id: true,
            name: true,
            email: true,
            stripeConnectedAccountId: true,
            stripePayoutsEnabled: true,
            stripeChargesEnabled: true,
            stripeAccountReady: true,
            externalBankLast4: true,
            externalBankName: true,
          },
        },
      },
    });

    if (!payout) {
      return NextResponse.json(
        { ok: false, error: "Payout not found." },
        { status: 404 }
      );
    }

    if (payout.status === PayoutStatus.PAID) {
      return NextResponse.json(
        {
          ok: false,
          error: "This payout has already been executed.",
          payout: {
            id: payout.id,
            status: payout.status,
            providerRef: payout.providerRef ?? null,
            executedAt: payout.executedAt?.toISOString() ?? null,
          },
        },
        { status: 409 }
      );
    }

    if (payout.status !== PayoutStatus.PENDING) {
      return NextResponse.json(
        {
          ok: false,
          error: `Only PENDING payouts can be executed. Current status: ${payout.status}`,
          payout: {
            id: payout.id,
            status: payout.status,
            providerRef: payout.providerRef ?? null,
            failureReason: payout.failureReason ?? null,
          },
        },
        { status: 400 }
      );
    }

    if (payout.providerRef) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "This payout already has a provider reference and may have been executed.",
          payout: {
            id: payout.id,
            status: payout.status,
            providerRef: payout.providerRef,
          },
        },
        { status: 409 }
      );
    }

    if (payout.amountCents <= 0) {
      return NextResponse.json(
        { ok: false, error: "Payout amount must be greater than zero." },
        { status: 400 }
      );
    }

    const driver = payout.driver;

    if (!driver?.stripeConnectedAccountId) {
      return NextResponse.json(
        {
          ok: false,
          error: "Driver does not have a Stripe connected account.",
          driver: {
            id: driver?.id ?? payout.driverId,
            email: driver?.email ?? null,
            stripeConnectedAccountId: null,
          },
        },
        { status: 400 }
      );
    }

    if (!driver.stripePayoutsEnabled || !driver.stripeAccountReady) {
      return NextResponse.json(
        {
          ok: false,
          error: "Driver Stripe account is not payout-ready.",
          driver: {
            id: driver.id,
            email: driver.email,
            stripeConnectedAccountId: driver.stripeConnectedAccountId,
            stripePayoutsEnabled: driver.stripePayoutsEnabled,
            stripeChargesEnabled: driver.stripeChargesEnabled,
            stripeAccountReady: driver.stripeAccountReady,
          },
        },
        { status: 400 }
      );
    }


    // Revalidate the payout using current accounting data.
    if (!payout.payoutWeekKey) {
      return NextResponse.json(
        {
          ok: false,
          error: "Payout week is missing. Manual review is required.",
        },
        { status: 409 }
      );
    }

    if (payout.executedAt) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "A previous payout execution was attempted. Reconciliation is required before retrying.",
        },
        { status: 409 }
      );
    }

    const rejection = await prisma.$transaction(async tx => {
    await lockDriverPayoutPlan(tx, payout.driverId);
    const currentDriver = await tx.user.findUnique({ where: { id: payout.driverId }, select: { stripeConnectedAccountId: true, stripePayoutsEnabled: true, stripeAccountReady: true } });
    if (!currentDriver || currentDriver.stripeConnectedAccountId !== driver.stripeConnectedAccountId || !currentDriver.stripePayoutsEnabled || !currentDriver.stripeAccountReady)
      return NextResponse.json({ ok: false, error: "Driver payout destination or readiness changed." }, { status: 409 });
    // Block execution when duplicate payout records exist.
    const duplicatePayout = await tx.payout.findFirst({
      where: {
        driverId: payout.driverId,
        payoutWeekKey: payout.payoutWeekKey,
        id: { not: payout.id },
      },
      select: {
        id: true,
        status: true,
        providerRef: true,
      },
    });

    if (duplicatePayout) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Multiple payout records exist for this driver and week. Manual review is required.",
          duplicatePayout,
        },
        { status: 409 }
      );
    }

    const billing = await buildDriverPayoutView(payout.driverId, tx);

    const selectedWeek =
      billing.weeklyPayouts.find(
        (week) => week.key === payout.payoutWeekKey
      ) ?? null;

    if (!selectedWeek) {
      return NextResponse.json(
        {
          ok: false,
          error: "Payout week could not be recalculated.",
        },
        { status: 409 }
      );
    }

    if (selectedWeek.payoutBlockedReason) return NextResponse.json({ ok: false, error: selectedWeek.payoutBlockedReason }, { status: 409 });

    const amountsMatch =
      selectedWeek.finalTransferAmountCents === payout.amountCents &&
      selectedWeek.cardPayableNetAmountCents ===
        payout.cardPayableNetAmountCents &&
      selectedWeek.cashRideServiceFeeOffsetCents ===
        payout.cashRideServiceFeeOffsetCents &&
      selectedWeek.driverDisputeFeeCents ===
        payout.driverDisputeFeeCents;

    if (
      !amountsMatch ||
      selectedWeek.finalTransferAmountCents <= 0
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "Payout amounts have changed. Manual review is required before execution.",
          saved: {
            amountCents: payout.amountCents,
            cardPayableNetAmountCents:
              payout.cardPayableNetAmountCents,
            cashRideServiceFeeOffsetCents:
              payout.cashRideServiceFeeOffsetCents,
            driverDisputeFeeCents:
              payout.driverDisputeFeeCents,
          },
          recalculated: {
            amountCents: selectedWeek.finalTransferAmountCents,
            cardPayableNetAmountCents:
              selectedWeek.cardPayableNetAmountCents,
            cashRideServiceFeeOffsetCents:
              selectedWeek.cashRideServiceFeeOffsetCents,
            driverDisputeFeeCents:
              selectedWeek.driverDisputeFeeCents,
          },
        },
        { status: 409 }
      );
    }

    const allocations = await tx.rideCancellationPayoutAllocation.findMany({ where: { payoutId: payout.id }, orderBy: { id: "asc" } });
    if (allocations.reduce((sum, a) => sum + a.netAmountCents, 0) !== selectedWeek.cancellationCompensationCents ||
        allocations.length !== selectedWeek.cancellationCompensationRideIds.length)
      return NextResponse.json({ ok: false, error: "Cancellation payout allocation mismatch." }, { status: 409 });
    if (allocations.length) {
      if (!cancellationPayoutEnabled() || body.confirmed !== true || body.expectedAmountCents !== payout.amountCents)
        return NextResponse.json({ ok: false, error: "Cancellation payout requires enabled sandbox integration and explicit amount confirmation." }, { status: 409 });
      // Bound a single execution's network work; large batches need explicit review.
      if (allocations.length > 20) return NextResponse.json({ ok: false, error: "Large cancellation allocation requires manual review." }, { status: 409 });
      for (const a of allocations) await verifyCancellationPayoutAllocation(tx, a);
    }
    const claim = await tx.payout.updateMany({
      where: {
        id: payout.id,
        status: PayoutStatus.PENDING,
        providerRef: null,
        executedAt: null,
        updatedAt: payout.updatedAt,
      },
      data: {
        executedAt: new Date(),
        failureReason: null,
      },
    });

    if (claim.count !== 1) {
      return NextResponse.json(
        {
          ok: false,
          error:
            "This payout is no longer available for execution. Refresh and try again.",
        },
        { status: 409 }
      );
    }
    return null;
    }, { maxWait: 5000, timeout: 120000 });
    if (rejection) return rejection;
    let confirmedTransferId: string | null = null;
    try {
      const transfer = await stripe.transfers.create(
        {
          amount: payout.amountCents,
          currency: String(payout.currency || "usd").toLowerCase(),
          destination: driver.stripeConnectedAccountId,
          metadata: {
            payoutId: payout.id,
            driverId: payout.driverId,
            payoutWeekKey: payout.payoutWeekKey ?? "",
            driverEmail: driver.email,
            driverName: driver.name ?? "",
            cardPayableNetAmountCents: String(payout.cardPayableNetAmountCents),
            cashRideServiceFeeOffsetCents: String(
              payout.cashRideServiceFeeOffsetCents
            ),
            driverDisputeFeeCents: String(payout.driverDisputeFeeCents),
            executedByAdminId: adminId,
          },
        },
        {
          idempotencyKey: `payout_execute_${payout.id}`,
        }
      );
      confirmedTransferId = transfer.id;
      const updated = await prisma.payout.update({
        where: { id: payout.id },
        data: {
          status: PayoutStatus.PAID,
          provider: "STRIPE",
          providerRef: transfer.id,
          executedAt: new Date(),
          failureReason: null,
        },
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
          updatedAt: true,
          executedAt: true,
          failureReason: true,
        },
      });

      if (driver.email) {
        void sendPayoutSuccessEmail({
          to: driver.email,
          driverName: driver.name ?? null,
          amountCents: updated.amountCents,
          currency: updated.currency,
          payoutWeekKey: updated.payoutWeekKey ?? null,
          payoutWeekStart: updated.payoutWeekStart ?? null,
          payoutWeekEnd: updated.payoutWeekEnd ?? null,
          transferId: transfer.id,
          externalBankName: driver.externalBankName ?? null,
          externalBankLast4: driver.externalBankLast4 ?? null,
        }).catch((emailError) => {
          console.error(
            "[POST /api/admin/payouts/execute] payout success email error:",
            emailError
          );
        });
      }

      return NextResponse.json({
        ok: true,
        payout: {
          id: updated.id,
          amountCents: updated.amountCents,
          currency: updated.currency,
          status: updated.status,
          provider: updated.provider,
          providerRef: updated.providerRef ?? null,
          payoutWeekKey: updated.payoutWeekKey ?? null,
          payoutWeekStart: updated.payoutWeekStart?.toISOString() ?? null,
          payoutWeekEnd: updated.payoutWeekEnd?.toISOString() ?? null,
          cardPayableNetAmountCents: updated.cardPayableNetAmountCents,
          cashRideServiceFeeOffsetCents: updated.cashRideServiceFeeOffsetCents,
          driverDisputeFeeCents: updated.driverDisputeFeeCents,
          createdAt: updated.createdAt.toISOString(),
          updatedAt: updated.updatedAt.toISOString(),
          executedAt: updated.executedAt?.toISOString() ?? null,
          failureReason: updated.failureReason ?? null,
        },
        transfer: {
          id: transfer.id,
          amount: transfer.amount,
          currency: transfer.currency,
          destination:
            typeof transfer.destination === "string"
              ? transfer.destination
              : transfer.destination?.id ?? null,
        },
        driver: {
          id: driver.id,
          name: driver.name ?? null,
          email: driver.email,
          stripeConnectedAccountId: driver.stripeConnectedAccountId,
          externalBankName: driver.externalBankName ?? null,
          externalBankLast4: driver.externalBankLast4 ?? null,
        },
      });

    } catch (error) {
      const message = getErrorMessage(error);

      const failureReason = confirmedTransferId
        ? `Stripe transfer ${confirmedTransferId} succeeded, but local payout confirmation failed. Reconciliation required. ${message}`
        : `Stripe transfer outcome is unconfirmed. Reconciliation required before retrying. ${message}`;

      await prisma.payout.updateMany({
        where: {
          id: payout.id,
          status: PayoutStatus.PENDING,
          providerRef: null,
        },
        data: {
          failureReason: failureReason.slice(0, 1000),
          ...(confirmedTransferId
            ? { providerRef: confirmedTransferId }
            : {}),
        },
      });

      console.error(
        "[POST /api/admin/payouts/execute] reconciliation required:",
        {
          payoutId: payout.id,
          confirmedTransferId,
          error,
        }
      );

      return NextResponse.json(
        {
          ok: false,
          error:
            "Payout execution could not be fully confirmed. Do not retry until Stripe reconciliation is completed.",
          payoutId: payout.id,
          providerRef: confirmedTransferId,
          reconciliationRequired: true,
        },
        { status: 500 }
      );
    }

  } catch (error) {
    console.error("[POST /api/admin/payouts/execute] error:", error);

    return NextResponse.json(
      {
        ok: false,
        error: getErrorMessage(error),
      },
      { status: 500 }
    );
  }
}