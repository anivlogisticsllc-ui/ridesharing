// pages/api/rider/add-tip.ts

import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import {
  PaymentType,
  RidePaymentStatus,
  RideStatus,
  TipStatus,
} from "@prisma/client";

type ApiResponse =
  | { ok: true }
  | { ok: false; error: string };

type SessionUser = {
  id?: string | null;
};

type RequestBody = {
  rideId?: string;
  tipAmountCents?: number;
  tipPercent?: number;
};

function isPositiveInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    Number.isInteger(value)
  );
}

function getBaseUrl(req: NextApiRequest): string {
  const protoHeader = req.headers["x-forwarded-proto"];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || "http";

  const hostHeader = req.headers["x-forwarded-host"] || req.headers.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;

  if (!host) {
    return "http://localhost:3000";
  }

  return `${proto}://${host}`;
}

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse<ApiResponse>
) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const session = await getServerSession(req, res, authOptions);
  const user = session?.user as SessionUser | undefined;
  const riderId = typeof user?.id === "string" ? user.id : null;

  if (!riderId) {
    return res.status(401).json({ ok: false, error: "Not authenticated" });
  }

  const { rideId, tipAmountCents, tipPercent } = (req.body ?? {}) as RequestBody;

  if (typeof rideId !== "string" || !rideId.trim()) {
    return res.status(400).json({ ok: false, error: "Invalid rideId" });
  }

  if (!isPositiveInt(tipAmountCents)) {
    return res.status(400).json({ ok: false, error: "Invalid tip amount" });
  }

  if (
    tipPercent !== 10 &&
    tipPercent !== 15 &&
    tipPercent !== 20
  ) {
    return res.status(400).json({
      ok: false,
      error: "Invalid tip percent",
    });
  }

  try {
    const payment = await prisma.ridePayment.findFirst({
      where: {
        rideId,
        riderId,
        paymentType: PaymentType.CARD,
        status: {
          in: [RidePaymentStatus.AUTHORIZED, RidePaymentStatus.PENDING],
        },
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {
        id: true,
        tipStatus: true,
        tipEligibleUntil: true,
        finalAmountCents: true,
      },
    });

    if (!payment) {
      return res.status(404).json({ ok: false, error: "Payment not found" });
    }

    if (payment.tipStatus !== TipStatus.ELIGIBLE) {
      return res.status(400).json({ ok: false, error: "Tip not allowed" });
    }

    if (
      payment.tipEligibleUntil &&
      new Date(payment.tipEligibleUntil).getTime() < Date.now()
    ) {
      return res.status(400).json({ ok: false, error: "Tip window expired" });
    }

    const finalFareCents = payment.finalAmountCents;

    if (
      typeof finalFareCents !== "number" ||
      !Number.isSafeInteger(finalFareCents) ||
      finalFareCents <= 0
    ) {
      return res.status(409).json({
        ok: false,
        error: "Final ride fare is not available.",
      });
    }

    const expectedTipAmountCents = Math.round(
      (finalFareCents * tipPercent) / 100
    );

    if (
      expectedTipAmountCents <= 0 ||
      tipAmountCents !== expectedTipAmountCents
    ) {
      return res.status(400).json({
        ok: false,
        error: "Tip amount does not match the final ride fare. Refresh the ride details.",
      });
    }

    const decisionTime = new Date();

    const claim = await prisma.ridePayment.updateMany({
      where: {
        id: payment.id,
        rideId,
        riderId,
        paymentType: PaymentType.CARD,
        capturedAt: null,
        stripePaymentIntentId: { not: null },
        status: {
          in: [
            RidePaymentStatus.AUTHORIZED,
            RidePaymentStatus.PENDING,
          ],
        },
        tipStatus: TipStatus.ELIGIBLE,
        finalAmountCents: finalFareCents,
        ride: {
          status: RideStatus.COMPLETED,
        },
        OR: [
          { tipEligibleUntil: null },
          { tipEligibleUntil: { gt: decisionTime } },
        ],
      },
      data: {
        tipStatus: TipStatus.PENDING,
        tipAmountCents: expectedTipAmountCents,
        tipPercent,
        tipSelectedAt: decisionTime,
        tipSkippedAt: null,
        tipChargedAt: null,
        stripeTipChargeId: null,
      },
    });

    if (claim.count !== 1) {
      return res.status(409).json({
        ok: false,
        error:
          "Tip selection is no longer available. Refresh the ride details.",
      });
    }

    const baseUrl = getBaseUrl(req);

    const captureRes = await fetch(`${baseUrl}/api/rider/capture-final`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        cookie: req.headers.cookie ?? "",
      },
      body: JSON.stringify({
        rideId,
        paymentId: payment.id,
      }),
    });

    const captureJson = (await captureRes.json().catch(() => null)) as
      | { ok: true }
      | { ok: false; error: string }
      | null;

    if (!captureRes.ok || !captureJson?.ok) {
      return res.status(400).json({
        ok: false,
        error:
          captureJson?.ok === false
            ? captureJson.error
            : "Tip saved, but final capture failed",
      });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Tip selection error:", err);
    return res.status(500).json({ ok: false, error: "Failed to save tip" });
  }
}