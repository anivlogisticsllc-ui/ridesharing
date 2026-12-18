import type { NextApiRequest, NextApiResponse } from "next";
import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]";
import { prisma } from "@/lib/prisma";
import { verifyRiderCancellationPayments, recoverRiderCancellationFee, canOfferCancellationRecovery } from "@/lib/payments/collectCardCancellationFee";
import { isCancellationFeeResolved } from "@/lib/payments/outstandingCancellationFees";
import { getBookingCancellationPolicy } from "@/lib/payments/rideCancellationBookingDisclosure";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await getServerSession(req, res, authOptions);
  const user = session?.user as { id?: string; role?: string } | undefined;
  if (!user?.id) return res.status(401).json({ ok: false, error: "Not authenticated" });
  if (user.role !== "RIDER") return res.status(403).json({ ok: false, error: "Rider account required" });
  const action = req.body?.action;
  if (req.method === "POST" && (!req.headers["content-type"]?.startsWith("application/json") || !["verify", "pay"].includes(action))) {
    return res.status(400).json({ ok: false, error: "Invalid cancellation payment request" });
  }
  try {
    if (req.method === "POST" && action === "verify") await verifyRiderCancellationPayments(user.id);
    if (req.method === "POST" && action === "pay") {
      const { feeId, requestId, cardId, confirmed } = req.body;
      if (confirmed !== true || typeof feeId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(feeId) ||
          typeof cardId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(cardId) ||
          typeof requestId !== "string" || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId)) {
        return res.status(400).json({ ok: false, error: "Explicit payment confirmation is required." });
      }
      if (!getBookingCancellationPolicy().enabled) return res.status(409).json({ ok: false, error: "Cancellation payment collection is disabled." });
      const owned = await prisma.rideCancellationFee.findFirst({ where: { id: feeId, riderId: user.id }, select: { id: true } });
      if (!owned) return res.status(404).json({ ok: false, error: "Cancellation fee not found." });
      await recoverRiderCancellationFee(user.id, feeId, requestId, cardId);
    }
    const [fees, rider] = await Promise.all([
      prisma.rideCancellationFee.findMany({ where: { riderId: user.id }, orderBy: { cancelledAt: "desc" }, select: {
        id: true, status: true, feeAmountCents: true, currency: true, capturedAmountCents: true, refundedAmountCents: true,
        capturedAt: true, reconciledAt: true, stripeChargeId: true, cancelledAt: true, reviewReason: true,
        originalPaymentType: true, ride: { select: { originCity: true, destinationCity: true } },
      } }),
      prisma.user.findUnique({ where: { id: user.id }, select: { paymentMethods: { where: { isDefault: true }, select: { id: true, brand: true, last4: true, stripePaymentMethodId: true } } } }),
    ]);
    const method = rider?.paymentMethods.length === 1 ? rider.paymentMethods[0] : null;
    const card = method?.stripePaymentMethodId && method.last4 ? { id: method.id, brand: method.brand, last4: method.last4 } : null;
    const unresolved = fees.filter(f => !isCancellationFeeResolved(f));
    const balance = { blocked: unresolved.length > 0, unresolvedCount: unresolved.length,
      underReview: unresolved.some(f => ["REVIEW_REQUIRED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(f.status)) };
    return res.status(200).json({ ok: true, ...balance, collectionEnabled: getBookingCancellationPolicy().enabled, card,
      fees: fees.map(f => ({ id: f.id, status: f.status, amountCents: f.feeAmountCents, currency: f.currency,
        capturedAmountCents: f.capturedAmountCents, refundedAmountCents: f.refundedAmountCents,
        cancelledAt: f.cancelledAt.toISOString(), route: f.ride, originalPaymentType: f.originalPaymentType,
        resolved: isCancellationFeeResolved(f), recoveryOffered: canOfferCancellationRecovery(f),
      })),
    });
  } catch (error) {
    console.error("[cancellation balance] verification or recovery failed", error);
    return res.status(500).json({ ok: false, error: "Unable to confirm cancellation payment status. Verify before trying again." });
  }
}
