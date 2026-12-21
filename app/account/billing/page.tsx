// app/account/billing/page.tsx

"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { cancellationHistoryTotals, cancellationPayoutLabel } from "@/lib/payouts/driverEarningsHistory";
import { type CancellationCompensationRow } from "@/lib/payouts/cancellationCompensation";
import CancellationFeeBilling from "@/components/rider/CancellationFeeBilling";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";

type Role = "RIDER" | "DRIVER" | "ADMIN";

function asRole(v: unknown): Role | null {
  return v === "RIDER" || v === "DRIVER" || v === "ADMIN" ? v : null;
}

type RiderPayment = {
  id: string;
  createdAt: string;
  status: string;
  currency: string;

  amountCents: number | null;
  baseFareCents?: number;
  tipCents?: number;
  discountCents?: number;
  convenienceFeeCents?: number;
  totalChargedCents?: number | null;

  paymentType: "CARD" | "CASH" | "UNKNOWN";
  tipStatus?: string | null;
  tipPercent?: number | null;

  refundIssued?: boolean;
  refundAmountCents?: number;
  fallbackCardChargedAt?: string | null;
  recordedFallbackCardAmountCents?: number | null;
  refundIssuedAt?: string | null;
  originalAmountCents?: number | null;
  netAmountCents?: number | null;
  cashPreserved?: boolean;
  accountingReviewReason?: string | null;
  cancellationState?: "AUTHORIZATION_CANCELED" | "REVIEW_REQUIRED" | null;
  authorizationCanceledAt?: string | null;
  authorizationAmountCents?: number | null;
  estimatedFareCents?: number | null;
  cancellationFeeState?: "PAID" | "WAIVED" | "PENDING" | "REVIEW_REQUIRED";
  cancellationFeeCents?: number;
  originalRidePaymentType?: string;
  recordedCancellationCaptureCents?: number | null;
  ride?: {
    id: string;
    tripCompletedAt?: string | null;
    departureTime: string | null;
    originCity: string | null;
    destinationCity: string | null;
    status: string | null;
  } | null;
  paymentMethod?: {
    id: string;
    provider: string;
    brand: string | null;
    last4: string | null;
    expMonth: number | null;
    expYear: number | null;
  } | null;
};

type DriverPayout = {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  createdAt: string;
};

type DriverTransaction = {
  id: string;
  rideId: string;
  createdAt: string;
  status: string;
  grossAmountCents: number;
  tipIncludedCents?: number;
  cardDeductedCents: number;
  serviceFeeCents: number;
  netAmountCents: number;
  paymentType: "CARD" | "CASH" | "UNKNOWN";
  payoutEligible: boolean;
  settlementType?:
    | "CARD_PAYOUT"
    | "CASH_COLLECTED"
    | "CASH_PRESERVED"
    | "REFUND_ADJUSTED"
    | "UNKNOWN";

  exclusionReason?: string | null;
  cardPaymentAttention?: "PENDING" | "REVIEW_REQUIRED" | null;
  refundIssued?: boolean;
  refundAmountCents?: number;
  fallbackCardChargedAt?: string | null;
  recordedFallbackCardAmountCents?: number | null;
  originalGrossAmountCents?: number;
  originalServiceFeeCents?: number;
  originalNetAmountCents?: number;
  refundIssuedAt?: string | null;
  driverDisputeFeeCents?: number;
  netAfterDisputeFeeCents?: number;
  ride: {
    id: string;
    departureTime: string | null;
    originCity: string | null;
    tripCompletedAt?: string | null;
    destinationCity: string | null;
    status: string | null;
  } | null;
};

type DriverMembershipCharge = {
  id: string;
  amountCents: number;
  currency: string;
  status: string;
  createdAt: string;
  paidAt: string | null;
  failedAt: string | null;
};

type RiderApiResponse =
  | {
      ok: true;
      payments: RiderPayment[];
      summary: {
        count: number;
        cancelledRideCount: number;
        totalAmountCents: number;
      };
    }
  | { ok: false; error: string };

type DriverApiResponse =
  | {
      ok: true;
      payouts: DriverPayout[];
      serviceFees: {
        totalFeesCents: number;
        currency: string;
        rideCount: number;
      };
      earningsSummary: {
        grossAmountCents: number;
        serviceFeeCents: number;
        netAmountCents: number;
        pendingNetAmountCents: number;
        paidNetAmountCents: number;
        rideCount: number;
        refundFeeChargedToDriverCents?: number;
        netAfterDisputeFeeCents?: number;
      };
      transactions: DriverTransaction[];
      cancellationCompensation?: CancellationCompensationRow[];
      membershipCharges: DriverMembershipCharge[];
    }
  | { ok: false; error: string };

type MeApiResponse =
  | {
      ok: true;
      user: {
        id: string;
        name: string | null;
        email: string;
        role: Role;
        onboardingCompleted: boolean;
        emailVerified?: boolean;
      };
      membership: {
        plan: string | null;
        kind: "NONE" | "TRIAL" | "PAID";
        status: "none" | "trialing" | "active" | "expired";
        active: boolean;
        trialEndsAt: string | null;
        currentPeriodEnd: string | null;
        cancelAtPeriodEnd: boolean;
      };
    }
  | { ok: false; error: string };

type RiderRange =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "this_month"
  | "all"
  | "custom";

type RiderStatusFilter =
  | "all"
  | "succeeded"
  | "completed"
  | "failed"
  | "refunded"
  | "cancelled"
  | "pending";

type RiderMethodFilter = "all" | "card" | "cash" | "unknown";

type DriverRange =
  | "today"
  | "yesterday"
  | "7d"
  | "30d"
  | "this_month"
  | "all"
  | "custom";

type RiderPaymentGroup = {
  key: string;
  sortAt: number;
  rows: RiderPayment[];
};

function money(cents: number, currency: string) {
  const c = (currency || "USD").toUpperCase();
  const amount = (Number.isFinite(cents) ? cents : 0) / 100;

  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: c,
    }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${c}`;
  }
}

function safeCents(v: unknown) {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
}

function isRefundRow(p: RiderPayment) {
  const status = String(
    p.status || ""
  ).toUpperCase();

  return (
    status === "REFUNDED" ||
    status === "PARTIALLY_REFUNDED" ||
    safeCents(p.refundAmountCents) > 0
  );
}

function riderTotalCharged(p: RiderPayment) {
  return typeof p.netAmountCents === "number"
    ? safeCents(p.netAmountCents)
    : 0;
}

function methodLabel(p: RiderPayment) {
  if (p.cancellationFeeState === "WAIVED") return "Not charged";
  if (p.cancellationFeeState) return p.cancellationFeeState === "PAID" ? "CARD" : "CARD (not confirmed)";
  if (isRefundRow(p)) return "CARD refund";
  if (p.paymentType === "CASH") return "CASH";
  if (p.paymentType === "CARD" && !p.paymentMethod) return "CARD";

  const m = p.paymentMethod;
  if (!m) return "—";

  const brand = (m.brand || m.provider || "").toUpperCase();
  const last4 = m.last4 ? `•••• ${m.last4}` : "";
  const exp =
    m.expMonth && m.expYear
      ? `Exp ${String(m.expMonth).padStart(2, "0")}/${String(m.expYear).slice(-2)}`
      : "";

  return [brand, last4, exp].filter(Boolean).join(" ");
}

function isCancelledRiderRide(p: RiderPayment) {
  return p.ride?.status === "CANCELLED";
}

function riderBillingDate(p: RiderPayment) {
  if (p.ride?.status === "COMPLETED") return p.ride.tripCompletedAt || p.ride.departureTime || p.createdAt;
  return p.authorizationCanceledAt || p.createdAt;
}

function finalPaymentLabel(
  p: RiderPayment,
  _group: RiderPaymentGroup
) {
  if (p.cancellationFeeState) {
    const text = p.cancellationFeeState === "PAID" ? "Cancellation fee paid" :
      p.cancellationFeeState === "WAIVED" ? "Cancellation fee waived" :
      p.cancellationFeeState === "PENDING" ? "Cancellation payment pending" : "Cancellation fee requires review";
    return <div><div className={p.netAmountCents == null ? "font-medium text-amber-700" : "font-medium text-slate-900"}>{text}</div>
      {p.cancellationFeeState === "PAID" ? <div className="text-xs text-slate-500">Verified payment recorded</div> : null}
      {p.netAmountCents == null && p.recordedCancellationCaptureCents != null && p.recordedCancellationCaptureCents > 0 ?
        <div className="text-xs text-slate-500">Recorded capture: {money(p.recordedCancellationCaptureCents, p.currency)} (requires review)</div> : null}
    </div>;
  }
  if (p.accountingReviewReason) {
    return (
      <div>
        <div className="font-medium text-amber-700">
          Reconciliation required
        </div>
        <div className="text-xs text-slate-500">
          {p.accountingReviewReason}
        </div>
      </div>
    );
  }

  if (p.cancellationState === "AUTHORIZATION_CANCELED") {
    if (p.ride?.status === "COMPLETED") return <div>
      <div className="font-medium text-amber-800">Completed ride · card payment not collected</div>
      <div className="text-xs text-slate-600">Authorization cancelled without capture.</div>
    </div>;
    return <div><div className="font-medium text-slate-700">Authorization cancelled</div>
      <div className="text-xs text-slate-500">No capture recorded. Card hold release timing depends on your card issuer.</div></div>;
  }

  if (p.cancellationState === "REVIEW_REQUIRED") {
    return <div className="font-medium text-amber-700">Cancelled ride payment requires review</div>;
  }

  if (p.cashPreserved) {
    return (
      <div>
        <div className="font-medium text-slate-900">
          CASH preserved
        </div>
        <div className="text-xs text-slate-500">
          Fallback card charge refunded after dispute.
        </div>
      </div>
    );
  }

  if (p.status === "REFUNDED") {
    return (
      <span className="font-medium text-slate-900">
        CARD refunded
      </span>
    );
  }

  if (p.status === "PARTIALLY_REFUNDED") {
    return (
      <span className="font-medium text-slate-900">
        CARD partially refunded
      </span>
    );
  }

  if (
    p.status === "PENDING" ||
    p.status === "AUTHORIZED"
  ) {
    return (
      <span className="text-slate-500">
        Not yet settled
      </span>
    );
  }

  if (p.status === "FAILED") {
    return (
      <span className="text-rose-700">
        Payment failed
      </span>
    );
  }

  if (p.paymentType === "CASH") {
    return (
      <span className="font-medium text-slate-900">
        CASH
      </span>
    );
  }

  if (p.paymentType === "CARD") {
    return (
      <span className="font-medium text-slate-900">
        CARD
      </span>
    );
  }

  return (
    <span className="text-slate-500">
      Unknown
    </span>
  );
}

// These are presentation rows, not new accounting transactions.
function riderRouteLabel(p: RiderPayment) {
  const from = p.ride?.originCity?.trim() || "Unknown";
  const to = p.ride?.destinationCity?.trim() || "Unknown";
  return `${from} → ${to}`;
}

function driverRouteLabel(t: DriverTransaction) {
  const from = t.ride?.originCity?.trim() || "Unknown";
  const to = t.ride?.destinationCity?.trim() || "Unknown";
  return `${from} → ${to}`;
}

function statusPill(status: string) {
  const s = String(status || "").toUpperCase();
  const isGood = ["SUCCEEDED", "PAID", "COMPLETED", "ACTIVE"].includes(s);
  const isBad = ["FAILED", "CANCELED", "CANCELLED", "REFUNDED", "EXPIRED", "UNCOLLECTED"].includes(s);

  const cls = isGood
    ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
    : isBad
    ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
    : "bg-slate-50 text-slate-700 ring-1 ring-slate-200";

  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {s || "—"}
    </span>
  );
}

function membershipUi(
  m: MeApiResponse extends { ok: true } ? MeApiResponse["membership"] : any
) {
  const status = m?.status || "none";

  if (status === "active") {
    return { label: "Active", tone: "good" as const, cta: "Manage membership" };
  }

  if (status === "trialing") {
    const ends = m?.trialEndsAt ? new Date(m.trialEndsAt).toLocaleDateString() : null;
    return {
      label: ends ? `Trial (ends ${ends})` : "Trial",
      tone: "good" as const,
      cta: "Manage membership",
    };
  }

  if (status === "expired") {
    const ended = m?.currentPeriodEnd ? new Date(m.currentPeriodEnd).toLocaleDateString() : null;
    return {
      label: ended ? `Expired (ended ${ended})` : "Expired",
      tone: "bad" as const,
      cta: "Activate membership",
    };
  }

  return { label: "Not active", tone: "warn" as const, cta: "Activate membership" };
}

function badge(tone: "good" | "warn" | "bad", text: string) {
  const cls =
    tone === "good"
      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
      : tone === "bad"
      ? "bg-rose-50 text-rose-700 ring-1 ring-rose-200"
      : "bg-amber-50 text-amber-800 ring-1 ring-amber-200";

  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {text}
    </span>
  );
}

function yyyyMmDd(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateInput(v: string) {
  if (!v) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(year, month - 1, day);
  return Number.isNaN(d.getTime()) ? null : d;
}

function matchesRange(rowDate: Date, range: RiderRange | DriverRange, from: string, to: string) {
  const row = new Date(rowDate);
  row.setHours(0, 0, 0, 0);

  const today = new Date();
  const startToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  if (range === "all") return true;
  if (range === "today") return row.getTime() === startToday.getTime();

  if (range === "yesterday") {
    const yesterday = new Date(startToday);
    yesterday.setDate(yesterday.getDate() - 1);
    return row.getTime() === yesterday.getTime();
  }

  if (range === "7d") {
    const start = new Date(startToday);
    start.setDate(start.getDate() - 6);
    return row >= start;
  }

  if (range === "30d") {
    const start = new Date(startToday);
    start.setDate(start.getDate() - 29);
    return row >= start;
  }

  if (range === "this_month") {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    return row >= start;
  }

  if (range === "custom") {
    const fromDate = parseDateInput(from);
    const toDate = parseDateInput(to);
    if (fromDate && row < fromDate) return false;
    if (toDate && row > toDate) return false;
    return true;
  }

  return true;
}

function matchesRiderStatus(p: RiderPayment, filter: RiderStatusFilter) {
  const s = String(p.status || "").toUpperCase();
  if (filter === "cancelled") return isCancelledRiderRide(p) || s === "CANCELED" || s === "CANCELLED";
  if (filter === "all") return true;
  if (filter === "succeeded") return s === "SUCCEEDED";
  if (filter === "completed") return p.ride?.status === "COMPLETED" || s === "COMPLETED";
  if (filter === "failed") return s === "FAILED";
  if (filter === "refunded") {
  return (
    s === "REFUNDED" ||
    s === "PARTIALLY_REFUNDED"
  );
}
  if (filter === "pending") return s === "PENDING" || s === "AUTHORIZED";
  return true;
}

function matchesMethod(paymentType: RiderPayment["paymentType"], filter: RiderMethodFilter) {
  if (filter === "all") return true;
  if (filter === "card") return paymentType === "CARD";
  if (filter === "cash") return paymentType === "CASH";
  if (filter === "unknown") return paymentType === "UNKNOWN";
  return true;
}

function matchesRiderQuery(p: RiderPayment, q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return true;

  const hay = [
    p.ride?.originCity || "",
    p.ride?.destinationCity || "",
    p.ride?.id || "",
    p.status || "",
    p.cancellationState || p.cancellationFeeState ? "cancelled canceled cancellation authorization" : "",
    p.originalRidePaymentType || "",
    p.paymentType || "",
    p.paymentMethod?.brand || "",
    p.paymentMethod?.last4 || "",
  ]
    .join(" ")
    .toLowerCase();

  return hay.includes(s);
}

function buildRiderPaymentGroups(payments: RiderPayment[]): RiderPaymentGroup[] {
  const map = new Map<string, RiderPaymentGroup>();

  for (const p of payments) {
    const key = p.ride?.id || `ungrouped_${p.id}`;
    const rowDate = new Date(riderBillingDate(p)).getTime();

    if (!map.has(key)) {
      map.set(key, {
        key,
        sortAt: rowDate,
        rows: [],
      });
    }

    const group = map.get(key)!;
    group.rows.push(p);
    group.sortAt = Math.max(group.sortAt, rowDate);
  }

  return Array.from(map.values())
    .map((group) => {
      group.rows.sort((a, b) => new Date(riderBillingDate(b)).getTime() - new Date(riderBillingDate(a)).getTime());
      return group;
    })
    .sort((a, b) => b.sortAt - a.sortAt);
}

const feeKinds = ["HDRIVEN usage fee", "Stripe processing (cancellation)", "Stripe processing (refund)", "Stripe processing (CARD)"] as const;
const treatments = ["Offset against eligible payout earnings", "Deducted from cancellation fee",
  "Pending confirmation", "Requires review"] as const;

type Fee = {
  source: DriverTransaction | CancellationCompensationRow;
  key: string;
  rideId: string;
  date: Date;
  route: string;
  method: string;
  kind: typeof feeKinds[number];
  treatment: typeof treatments[number];
  cents: number;
};

function driverFees(transactions: DriverTransaction[], cancellations: CancellationCompensationRow[]) {
  const rows: Fee[] = [];
  for (const t of transactions) {
    const date = new Date(t.ride?.tripCompletedAt || t.ride?.departureTime || t.createdAt);
    if (Number.isNaN(date.getTime())) continue;
    const base = { source: t, rideId: t.rideId, date, route: driverRouteLabel(t), method: t.paymentType };
    const treatment = t.cardPaymentAttention === "REVIEW_REQUIRED" ? treatments[3]
      : t.cardPaymentAttention === "PENDING" || t.status === "PENDING" ? treatments[2]
      : t.payoutEligible || t.settlementType === "CASH_COLLECTED" || t.settlementType === "CASH_PRESERVED"
        ? treatments[0] : treatments[3];
    const usage = safeCents(t.serviceFeeCents);
    const dispute = safeCents(t.driverDisputeFeeCents);
    if (t.cardDeductedCents > 0) rows.push({ ...base, key: "card:" + t.id, kind: feeKinds[3],
      cents: t.cardDeductedCents, treatment: treatments[0] });
    if (usage) rows.push({ ...base, key: "usage:" + t.id, kind: feeKinds[0], cents: usage, treatment });
    if (dispute) rows.push({ ...base, key: "dispute:" + t.id, kind: feeKinds[2], cents: dispute,
      treatment: treatments[0] });
  }
  for (const c of cancellations) {
    const date = new Date(c.cancelledAt);
    const cents = cancellationHistoryTotals([c]).processingCents;
    if (!cents || Number.isNaN(date.getTime())) continue;
    rows.push({ source: c, key: "processing:" + c.rideId, rideId: c.rideId, date,
      route: c.originCity + " → " + c.destinationCity, method: c.originalPaymentType,
      kind: feeKinds[1], cents, treatment: c.payoutState === "REVIEW_REQUIRED" ? treatments[3] : treatments[1] });
  }
  return rows.sort((a, b) => b.date.getTime() - a.date.getTime());
}

function FeeDetails({ fee }: { fee: Fee }) {
  const source = fee.source;
  const fields: [string, string][] = [];
  const amount = (value?: number | null) => value == null ? "Unavailable" : money(value, "USD");
  if ("cancelledAt" in source) {
    fields.push(
      ["Cancellation fee", amount(source.feeAmountCents)],
      ["Stripe processing", amount(source.processorFeeCents)],
      ["Driver earnings", amount(source.netAmountCents)],
      ["Weekly payout", cancellationPayoutLabel(source)]
    );
    if (source.payoutWeekKey) fields.push(["Payout week", source.payoutWeekKey]);
  } else {
    fields.push(
      ["Gross earnings", amount(source.grossAmountCents)],
      ["Tip (included in gross)", amount(source.tipIncludedCents)],
      ["HDRIVEN usage fee", amount(source.serviceFeeCents)],
      ["Stripe processing (CARD deducted)", amount(source.cardDeductedCents)],
      ["Stripe processing (refund)", amount(source.driverDisputeFeeCents)],
      ["Driver earnings after fees", amount(source.netAfterDisputeFeeCents)],
      ["Transaction status", source.status]
    );
    if (source.refundIssued) fields.push(["Refund amount", amount(source.refundAmountCents)]);
    if (source.exclusionReason) fields.push(["Payout note", source.exclusionReason]);
  }
  return (
    <div className="space-y-3 rounded-xl bg-slate-50 p-4">
      <p className="font-medium text-slate-900">{fee.kind} · {amount(fee.cents)}</p>
      <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {fields.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-slate-600">{label}</dt>
            <dd className="mt-1 font-medium tabular-nums text-slate-900">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>Ride ID: {fee.rideId}</span>
        <Link className="font-medium text-blue-700 underline" href={`/driver/rides/${encodeURIComponent(fee.rideId)}`}>
          View ride
        </Link>
      </div>
    </div>
  );
}

function riderReview(p: RiderPayment) {
  return p.accountingReviewReason ||
    (p.cancellationState === "REVIEW_REQUIRED" || p.cancellationFeeState === "REVIEW_REQUIRED"
      ? "Cancellation requires review" : p.netAmountCents == null ? "Net amount unavailable" : "");
}

function riderCsv(rows: RiderPayment[]) {
  const cell = (value: string) => {
    const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const amount = (v?: number | null) => v == null ? "" : (safeCents(v) / 100).toFixed(2);
  const lines = [["Billing date (UTC)", "Ride ID", "Record ID", "Origin", "Destination", "Ride status",
    "Payment status", "Method", "Currency", "Base fare", "Tip", "Discount", "Convenience fee",
    "Refund", "Cancellation fee", "Cancellation status", "Net included in total", "Review reason"].join(",")];
  for (const p of rows) {
    lines.push([
      ...[new Date(riderBillingDate(p)).toISOString(), p.ride?.id ?? "", p.id,
        p.ride?.originCity ?? "", p.ride?.destinationCity ?? "", p.ride?.status ?? "",
        p.status, p.paymentType, p.currency].map(cell),
      amount(p.baseFareCents), amount(p.tipCents), amount(p.discountCents), amount(p.convenienceFeeCents),
      amount(p.refundAmountCents), amount(p.cancellationFeeCents), cell(p.cancellationFeeState ?? ""),
      amount(p.netAmountCents), cell(riderReview(p)),
    ].join(","));
  }
  return lines.join("\r\n");
}

function exportRiderPayments(rows: RiderPayment[]) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF", riderCsv(rows)], { type: "text/csv;charset=utf-8" }));
  link.download = "HDRIVEN-rider-payments.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function exportFees(rows: Fee[]) {
  const cells = [["Ride date (UTC)", "Ride ID", "Route", "Ride method", "Fee category", "Treatment", "HDRIVEN usage fee (USD)", "Stripe processing fee (USD)"],
    ...rows.map(f => [f.date.toISOString(), f.rideId, f.route, f.method, f.kind, f.treatment,
      f.kind === feeKinds[0] ? (f.cents / 100).toFixed(2) : "",
      f.kind === feeKinds[0] ? "" : (f.cents / 100).toFixed(2)])];
  const csv = cells.map(row => row.map((v, i) => {
    const value = i < 6 && /^\s*[=+@-]/.test(v) ? "'" + v : v;
    return '"' + value.replace(/"/g, '""') + '"';
  }).join(",")).join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  link.download = "HDRIVEN-driver-fees.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export default function AccountBillingPage() {
  const router = useRouter();
  const { data: session, status } = useSession();

  const role = asRole((session?.user as any)?.role);

  const showRider = role === "RIDER";
  const showDriver = role === "DRIVER" || role === "ADMIN";
  const showBothSections = role === "ADMIN";

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [allRiderPayments, setAllRiderPayments] = useState<RiderPayment[]>([]);
  const [billingRevision, setBillingRevision] = useState(0);
  const [driverBilling, setDriverBilling] = useState<DriverApiResponse | null>(null);
  const [meMembership, setMeMembership] = useState<any>(null);

  const [range, setRange] = useState<RiderRange>("30d");
  const [statusFilter, setStatusFilter] = useState<RiderStatusFilter>("all");
  const [methodFilter, setMethodFilter] = useState<RiderMethodFilter>("all");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState(() =>
    yyyyMmDd(new Date(new Date().setDate(new Date().getDate() - 29)))
  );
  const [to, setTo] = useState(() => yyyyMmDd(new Date()));

  const [driverRange, setDriverRange] = useState<DriverRange>("30d");
  const [expandedFee, setExpandedFee] = useState<string | null>(null);
  const [feeKind, setFeeKind] = useState("All");
  const [treatment, setTreatment] = useState("All");
  const [driverQ, setDriverQ] = useState("");
  const [driverFrom, setDriverFrom] = useState(() =>
    yyyyMmDd(new Date(new Date().setDate(new Date().getDate() - 29)))
  );
  const [driverTo, setDriverTo] = useState(() => yyyyMmDd(new Date()));

  const callbackUrl = useMemo(() => "/account/billing", []);

  useEffect(() => {
    if (status === "loading") return;

    if (!session) {
      router.replace(`/auth/login?callbackUrl=${encodeURIComponent(callbackUrl)}`);
      return;
    }

    if (!role) {
      router.replace("/");
      return;
    }

    let cancelled = false;

    async function load() {
      try {
        setLoading(true);
        setError(null);

        const meRes = await fetch("/api/auth/me", { cache: "no-store" });
        const meJson = (await meRes.json().catch(() => null)) as MeApiResponse | null;

        if (meRes.ok && meJson && "ok" in meJson && meJson.ok) {
          if (!cancelled) setMeMembership(meJson.membership);
        } else if (!cancelled) {
          setMeMembership(null);
        }

        if (showRider || showBothSections) {
          const res = await fetch("/api/account/billing/rider?take=1000", {
            cache: "no-store",
          });

          const json = (await res.json().catch(() => null)) as RiderApiResponse | null;
          if (!res.ok || !json || !("ok" in json) || !json.ok) {
            throw new Error((json as any)?.error || "Failed to load rider billing");
          }

          if (!cancelled) setAllRiderPayments(json.payments || []);
        } else if (!cancelled) {
          setAllRiderPayments([]);
        }

        if (showDriver || showBothSections) {
          const res = await fetch("/api/account/billing/driver", {
            cache: "no-store",
          });
          const json = (await res.json().catch(() => null)) as DriverApiResponse | null;

          if (!res.ok || !json || !("ok" in json) || !json.ok) {
            throw new Error((json as any)?.error || "Failed to load driver billing");
          }

          if (!cancelled) setDriverBilling(json);
        } else if (!cancelled) {
          setDriverBilling(null);
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || "Failed to load billing data");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();

    return () => {
      cancelled = true;
    };
  }, [session, status, role, router, callbackUrl, showRider, showDriver, showBothSections, billingRevision]);

  const visibleRiderPayments = useMemo(() => {
    return allRiderPayments.filter((p) => {
      const rowDate = new Date(riderBillingDate(p));
      if (Number.isNaN(rowDate.getTime())) return false;

      if (!matchesRange(rowDate, range, from, to)) return false;
      if (!matchesRiderStatus(p, statusFilter)) return false;
      if (!matchesMethod(p.paymentType, methodFilter)) return false;
      if (!matchesRiderQuery(p, q)) return false;

      return true;
    });
  }, [allRiderPayments, range, from, to, statusFilter, methodFilter, q]);

  const riderSummary = useMemo(() => {
    const totalAmountCents = visibleRiderPayments.reduce(
      (sum, p) => sum + riderTotalCharged(p),
      0
    );

    const nonCancelledPayments = visibleRiderPayments.filter(p => !isCancelledRiderRide(p));
    const uniqueRideIds = new Set(nonCancelledPayments.map(p => p.ride?.id || `ungrouped_${p.id}`));
    const cancelledRideCount = new Set(visibleRiderPayments.filter(isCancelledRiderRide).map(p => p.ride!.id)).size;
    const nonCancelledTotalCents = nonCancelledPayments.reduce((sum, p) => sum + riderTotalCharged(p), 0);

    const reviewRows = visibleRiderPayments.filter(p => riderReview(p));

    return {
      count: uniqueRideIds.size,
      cancelledRideCount,
      completedCents: nonCancelledPayments.reduce((sum,p) =>
        p.ride?.status === "COMPLETED" ? sum + riderTotalCharged(p) : sum, 0),
      nonCancelledTotalCents,
      totalAmountCents,
      reviewRows,
      reviewCount: reviewRows.length,
    };
  }, [visibleRiderPayments]);

  const riderPaymentGroups = useMemo(() => {
    return buildRiderPaymentGroups(visibleRiderPayments);
  }, [visibleRiderPayments]);

  const driverUi = driverBilling?.ok ? driverBilling : null;
  const fees = useMemo(() => {
    if (!driverUi) return [];
    const query = driverQ.trim().toLowerCase();
    return driverFees(driverUi.transactions, driverUi.cancellationCompensation ?? []).filter(f =>
      matchesRange(f.date, driverRange, driverFrom, driverTo) &&
      (feeKind === "All" || feeKind === f.kind) &&
      (treatment === "All" || treatment === f.treatment) &&
      [f.route, f.rideId].some(v => v.toLowerCase().includes(query))
    );
  }, [driverUi, driverQ, driverRange, driverFrom, driverTo, feeKind, treatment]);

  const m = membershipUi(meMembership);

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <div className="mx-auto max-w-6xl space-y-6 px-4 py-10">
        <header className="space-y-2">
          <h1 className="text-2xl font-semibold text-slate-900">Account billing</h1>
          <p className="text-sm text-slate-600">
            {role === "DRIVER" ? "Membership, saved cards, platform usage fees and other deductions."
              : "Ride payments, saved cards and membership charges."}
          </p>
        </header>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-sm text-slate-500">Loading billing data…</p>
          </div>
        ) : error ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-700 shadow-sm">
            <p className="text-sm font-medium">Could not load billing</p>
            <p className="mt-1 text-sm">{error}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => router.refresh()}
                className="rounded-full border border-rose-200 bg-white px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                Reload
              </button>
              <Link
                href="/"
                className="rounded-full border border-rose-200 bg-white px-3 py-1 text-xs font-medium text-rose-700 hover:bg-rose-50"
              >
                Back home
              </Link>
            </div>
          </div>
        ) : (
          <>
            <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">Membership</h2>
                  <p className="mt-1 text-sm text-slate-600">Status: {badge(m.tone, m.label)}</p>
                  <p className="mt-2 text-xs text-slate-500">
                    {role === "DRIVER"
                      ? "Manage your driver membership and review renewal settings."
                      : "If your membership is expired, you won’t be able to request rides until you activate a plan."}
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <Link
                    href="/billing/membership"
                    className="inline-flex items-center rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    {m.cta}
                  </Link>

                  <Link
                    href="/account/billing/payment-method"
                    className="inline-flex items-center rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                  >
                    Manage cards
                  </Link>
                </div>
              </div>
            </section>

            {showRider && <CancellationFeeBilling onPaymentUpdated={() => setBillingRevision(n => n + 1)} />}

            {(showRider || showBothSections) && (
              <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <div>
                  <div className="flex items-center justify-between gap-3">
                    <h2 className="text-sm font-semibold text-slate-900">Ride payments</h2>
                    <button type="button" disabled={!visibleRiderPayments.length}
                      className="text-sm underline disabled:opacity-50"
                      onClick={() => exportRiderPayments(visibleRiderPayments)}>Export CSV</button>
                  </div>
                  <p className="text-xs text-slate-500">Recorded ride payments, cancellation fees and card authorizations. Completed rides use the completion date or scheduled date. Cancellations use the recorded cancellation date. Total includes verified cancellation charges once. Rides without payment records are available in the <Link href="/rider/portal" className="underline">Rider portal</Link>.</p>
                </div>

                <div className="grid gap-3 lg:grid-cols-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                      Non-cancelled rides shown
                    </p>
                    <p className="mt-2 text-xl font-semibold text-slate-900">
                      {riderSummary.count}
                    </p>
                    <p className="mt-1 text-xs text-slate-500">{riderSummary.cancelledRideCount} cancelled ride(s) with payment records</p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                      Recorded net payments
                    </p>
                    <p className="mt-2 text-xl font-semibold text-slate-900">
                      {money(riderSummary.totalAmountCents, "USD")}
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      Completed rides {money(riderSummary.completedCents, "USD")} ·
                      {riderSummary.nonCancelledTotalCents !== riderSummary.completedCents &&
                        <> Other payments {money(riderSummary.nonCancelledTotalCents - riderSummary.completedCents, "USD")} · </>}
                      Cancellations {money(riderSummary.totalAmountCents - riderSummary.nonCancelledTotalCents, "USD")}
                    </p>
                    {riderSummary.reviewCount > 0 && (
                      <details className="mt-2 text-xs text-amber-800">
                        <summary className="cursor-pointer underline">View records needing review</summary>
                        {riderSummary.reviewRows.map(p => (
                          <p key={p.id} className="mt-2 break-words">
                            {new Date(riderBillingDate(p)).toLocaleDateString()} · {p.ride?.id || p.id}
                            <br />{riderReview(p)}
                          </p>
                        ))}
                      </details>
                    )}
                    {riderSummary.reviewCount > 0 ? (
                      <p className="mt-2 text-xs text-amber-700">
                        {riderSummary.reviewCount} payment record(s)
                        require reconciliation. The displayed total
                        may be incomplete.
                      </p>
                    ) : null}
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                      Average non-cancelled ride
                    </p>
                    <p className="mt-2 text-xl font-semibold text-slate-900">
                      {riderSummary.count > 0
                        ? money(Math.round(riderSummary.nonCancelledTotalCents / riderSummary.count), "USD")
                        : money(0, "USD")}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                      Filter scope
                    </p>
                    <p className="mt-2 text-sm font-medium text-slate-900">
                      {range === "today"
                        ? "Today"
                        : range === "yesterday"
                        ? "Yesterday"
                        : range === "7d"
                        ? "Last 7 days"
                        : range === "30d"
                        ? "Last 30 days"
                        : range === "this_month"
                        ? "This month"
                        : range === "custom"
                        ? "Custom"
                        : "All time"}
                    </p>
                  </div>
                </div>

                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Date range
                    </label>
                    <select
                      value={range}
                      onChange={(e) => setRange(e.target.value as RiderRange)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="today">Today</option>
                      <option value="yesterday">Yesterday</option>
                      <option value="7d">Last 7 days</option>
                      <option value="30d">Last 30 days</option>
                      <option value="this_month">This month</option>
                      <option value="all">All time</option>
                      <option value="custom">Custom</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Status
                    </label>
                    <select
                      value={statusFilter}
                      onChange={(e) => setStatusFilter(e.target.value as RiderStatusFilter)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="all">All</option>
                      <option value="succeeded">Succeeded</option>
                      <option value="cancelled">Cancelled</option>
                      <option value="completed">Completed</option>
                      <option value="failed">Failed</option>
                      <option value="refunded">Refunded</option>
                      <option value="pending">Pending</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Method
                    </label>
                    <select
                      value={methodFilter}
                      onChange={(e) => setMethodFilter(e.target.value as RiderMethodFilter)}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    >
                      <option value="all">All</option>
                      <option value="card">Card</option>
                      <option value="cash">Cash</option>
                      <option value="unknown">Unknown</option>
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                      Search route
                    </label>
                    <input
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder="City, route, last4..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>

                  <div className="flex items-end">
                    <button
                      type="button"
                      onClick={() => {
                        setRange("30d");
                        setStatusFilter("all");
                        setMethodFilter("all");
                        setQ("");
                        setFrom(yyyyMmDd(new Date(new Date().setDate(new Date().getDate() - 29))));
                        setTo(yyyyMmDd(new Date()));
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Reset filters
                    </button>
                  </div>
                </div>

                {range === "custom" ? (
                  <div className="grid gap-3 md:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        From
                      </label>
                      <input
                        type="date"
                        value={from}
                        onChange={(e) => setFrom(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        To
                      </label>
                      <input
                        type="date"
                        value={to}
                        onChange={(e) => setTo(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                ) : null}

                {riderPaymentGroups.length === 0 ? (
                  <p className="text-sm text-slate-500">No ride payments match the current filters.</p>
                ) : (
                  <div className="overflow-hidden rounded-xl border border-slate-200">
                    <div className="overflow-auto">
                      <table className="min-w-full text-sm">
                        <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                          <tr>
                            <th className="px-4 py-2 text-left">Date</th>
                            <th className="px-4 py-2 text-left">Route</th>
                            <th className="px-4 py-2 text-left">Status</th>
                            <th className="px-4 py-2 text-left">Method</th>
                            <th className="px-4 py-2 text-left">Final payment</th>
                            <th className="px-4 py-2 text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody>
                          {riderPaymentGroups.map((group) => (
                            <React.Fragment key={group.key}>
                              {group.rows.map((p) => (
                                <tr
                                  key={p.id}
                                  className={
                                    isRefundRow(p) || p.cancellationState || p.cancellationFeeState
                                      ? "border-t border-slate-100 bg-rose-50/40"
                                      : "border-t border-slate-100"
                                  }
                                >
                                  <td className="px-4 py-2 text-slate-700">
                                    {new Date(riderBillingDate(p)).toLocaleDateString()}
                                    {p.ride?.status !== "COMPLETED" && (p.authorizationCanceledAt || p.cancellationFeeState) ? <div className="text-xs text-slate-500">Cancellation date</div> : null}
                                  </td>
                                  <td className="px-4 py-2 text-slate-700">
                                    <div>{riderRouteLabel(p)}</div>
                                    {p.cancellationFeeState ? (
                                      <div className="mt-1 text-xs text-slate-500">Original ride: {p.originalRidePaymentType} | Cancellation fee: {money(safeCents(p.cancellationFeeCents), p.currency)}</div>
                                    ) : p.cancellationState && (p.authorizationAmountCents != null || p.status === "CANCELED" || p.status === "AUTHORIZED" || p.status === "PENDING" || p.status === "FAILED") ? (
                                      <div className="mt-1 space-y-1 text-xs text-slate-500">
                                        {p.estimatedFareCents != null ? <div>Recorded estimate (not a charge): {money(p.estimatedFareCents, p.currency)}</div> : null}
                                        {p.authorizationAmountCents != null ? <div>{p.cancellationState === "AUTHORIZATION_CANCELED" ? "Recorded authorization" : "Recorded card amount (not a confirmed charge)"}: {money(p.authorizationAmountCents, p.currency)}</div> : null}
                                      </div>
                                    ) : (
                                      <div className="mt-1 text-xs text-slate-500">
                                        Base {money(safeCents(p.baseFareCents), p.currency)} · Tip {money(safeCents(p.tipCents), p.currency)}
                                        {typeof p.tipPercent === "number" ? ` (${p.tipPercent}%)` : ""} ·
                                        Discount {money(safeCents(p.discountCents), p.currency)} ·
                                        Fee {money(safeCents(p.convenienceFeeCents), p.currency)}
                                      </div>
                                    )}
                                  </td>
                                  <td className="px-4 py-2">{statusPill(p.cancellationFeeState ? "CANCELED" : p.status)}</td>
                                  <td className="px-4 py-2 text-slate-700">{methodLabel(p)}</td>
                                  <td className="px-4 py-2 text-slate-700">
                                    {finalPaymentLabel(p, group)}
                                  </td>
                                  <td className="px-4 py-2 text-right font-medium text-slate-900">
                                    {p.netAmountCents == null ? (
                                      <span className="text-xs text-amber-700">
                                        {p.cancellationFeeState === "PENDING" ? "Pending" : "Requires review"}
                                      </span>
                                    ) : (
                                      money(riderTotalCharged(p), p.currency)
                                    )}

                                    {safeCents(p.refundAmountCents) > 0 ? (
                                      <div className="mt-1 space-y-1 text-xs font-normal">
                                        <div className="text-slate-500">
                                          Charged:{" "}
                                          {money(
                                            safeCents(p.originalAmountCents),
                                            p.currency
                                          )}
                                        </div>

                                        <div className="text-emerald-700">
                                          Refunded:{" "}
                                          {money(
                                            -safeCents(p.refundAmountCents),
                                            p.currency
                                          )}
                                        </div>
                                      </div>
                                    ) : null}
                                  </td>
                                </tr>
                              ))}
                            </React.Fragment>
                          ))}

                          <tr className="border-t-2 border-slate-200 bg-slate-50">
                            <td className="px-4 py-3 text-slate-500" colSpan={5}>
                              <span className="font-semibold text-slate-800">Total</span>
                              <span className="ml-2 text-xs">
                                ({riderSummary.count} non-cancelled, {riderSummary.cancelledRideCount} cancelled ride(s) with payment records)
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right font-semibold text-slate-900">
                              {money(riderSummary.totalAmountCents, "USD")}
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </section>
            )}

            {(showDriver || showBothSections) && (
              <>
                <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h2 className="font-semibold text-slate-900">Driver fees and deductions</h2>
                    <div className="flex gap-4 text-sm">
                      <Link className="underline" href="/driver/payments">Earnings</Link>
                      <Link className="underline" href="/driver/payouts">Payouts</Link>
                      <button className="underline disabled:opacity-50" type="button" disabled={!fees.length}
                        onClick={() => exportFees(fees)}>Export CSV</button>
                    </div>
                  </div>
                  <p className="text-sm text-slate-600">
                    HDRIVEN platform usage fees reduce eligible payout earnings for both CARD and CASH rides.
                    CARD earnings include any listed Stripe processing deduction and usage fee. CASH fees reduce the weekly transfer.
                    Check Payouts for settlement details.
                  </p>
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        Date range
                      </label>
                      <select
                        value={driverRange}
                        onChange={(e) => setDriverRange(e.target.value as DriverRange)}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      >
                        <option value="today">Today</option>
                        <option value="yesterday">Yesterday</option>
                        <option value="7d">Last 7 days</option>
                        <option value="30d">Last 30 days</option>
                        <option value="this_month">This month</option>
                        <option value="all">All time</option>
                        <option value="custom">Custom</option>
                      </select>
                    </div>

                    {[
                      { label: "Fee category", options: feeKinds, value: feeKind, change: setFeeKind },
                      { label: "Treatment", options: treatments, value: treatment, change: setTreatment },
                    ].map(field => (
                      <label key={field.label} className="text-xs text-slate-600">{field.label}
                        <select className="mt-1 block w-full rounded-lg border border-slate-300 p-2 text-sm"
                          value={field.value} onChange={e => field.change(e.target.value)}>
                          {["All", ...field.options].map(v => <option key={v}>{v}</option>)}
                        </select>
                      </label>
                    ))}
                    <div>
                      <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                        Search route
                      </label>
                      <input
                        value={driverQ}
                        onChange={(e) => setDriverQ(e.target.value)}
                        placeholder="City, route, ride id..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>

                    <div className="flex items-end">
                      <button
                        type="button"
                        onClick={() => {
                          setDriverRange("30d");
                          setExpandedFee(null);
                          setFeeKind("All");
                          setTreatment("All");
                          setDriverQ("");
                          setDriverFrom(
                            yyyyMmDd(new Date(new Date().setDate(new Date().getDate() - 29)))
                          );
                          setDriverTo(yyyyMmDd(new Date()));
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Reset filters
                      </button>
                    </div>
                  </div>

                  {driverRange === "custom" ? (
                    <div className="grid gap-3 md:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                          From
                        </label>
                        <input
                          type="date"
                          value={driverFrom}
                          onChange={(e) => setDriverFrom(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>

                      <div>
                        <label className="mb-1 block text-[11px] font-medium uppercase tracking-wide text-slate-500">
                          To
                        </label>
                        <input
                          type="date"
                          value={driverTo}
                          onChange={(e) => setDriverTo(e.target.value)}
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                        />
                      </div>
                    </div>
                  ) : null}

                  <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
                    {[...feeKinds, "Total fees"].map(label => (
                      <div key={label} className="rounded-xl bg-slate-50 p-3">
                        <dt className="text-xs text-slate-600">{label}</dt>
                        <dd className="mt-1 text-lg font-semibold tabular-nums">
                          {money(fees.reduce((sum, f) => sum + (label === "Total fees" || f.kind === label ? f.cents : 0), 0), "USD")}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-xs text-slate-600">
                    Totals use the ride or cancellation date and include estimates awaiting confirmation.
                    Membership charges appear separately. These totals do not indicate a balance due.
                  </p>
                  {!fees.length ? <p className="text-sm">No fees match these filters.</p> : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-slate-50 text-xs text-slate-600">
                          <tr>{["Ride date", "Route", "Ride method", "Fee category", "Treatment", "HDRIVEN usage fee", "Stripe processing fee", "Details"].map(h =>
                            <th key={h} className={h === "HDRIVEN usage fee" || h === "Stripe processing fee" ? "p-3 text-right" : "p-3"}>{h}</th>)}</tr>
                        </thead>
                        <tbody>{fees.map(f => {
                          const open = expandedFee === f.key;
                          const panelId = "fee-" + encodeURIComponent(f.key);
                          return (
                            <React.Fragment key={f.key}>
                              <tr className="border-t border-slate-100">
                                <td className="p-3">{f.date.toLocaleString()}</td>
                                <td className="p-3">{f.route}</td>
                                <td className="p-3">{f.method}</td>
                                <td className="p-3">{f.kind}</td>
                                <td className="p-3 text-xs text-slate-600">{f.treatment}</td>
                                <td className="p-3 text-right font-medium tabular-nums">{f.kind === feeKinds[0] ? money(f.cents, "USD") : "—"}</td>
                                <td className="p-3 text-right font-medium tabular-nums">{f.kind === feeKinds[0] ? "—" : money(f.cents, "USD")}</td>
                                <td className="p-3">
                                  <button type="button" aria-expanded={open}
                                    aria-controls={open ? panelId : undefined}
                                    aria-label={`${open ? "Hide" : "Show"} details for ${f.kind}, ${f.route}, ${f.date.toLocaleString()}`}
                                    onClick={() => setExpandedFee(open ? null : f.key)}
                                    className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-600">
                                    {open ? "Hide" : "Details"}
                                  </button>
                                </td>
                              </tr>
                              {open && (
                                <tr id={panelId}>
                                  <td colSpan={8} className="px-3 pb-3"><FeeDetails fee={f} /></td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}</tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Membership charges</h2>
                    <p className="text-xs text-slate-500">Your membership billing history.</p>
                  </div>

                  {!driverUi || driverUi.membershipCharges.length === 0 ? (
                    <p className="text-sm text-slate-500">No membership charges yet.</p>
                  ) : (
                    <div className="overflow-hidden rounded-xl border border-slate-200">
                      <div className="overflow-auto">
                        <table className="min-w-full text-sm">
                          <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                            <tr>
                              <th className="px-4 py-2 text-left">Date</th>
                              <th className="px-4 py-2 text-left">Status</th>
                              <th className="px-4 py-2 text-right">Amount</th>
                            </tr>
                          </thead>
                          <tbody>
                            {driverUi.membershipCharges.map((c) => (
                              <tr key={c.id} className="border-t border-slate-100">
                                <td className="px-4 py-2 text-slate-700">
                                  {new Date(c.createdAt).toLocaleDateString()}
                                </td>
                                <td className="px-4 py-2">{statusPill(c.status)}</td>
                                <td className="px-4 py-2 text-right font-medium text-slate-900">
                                  {money(c.amountCents, c.currency)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </div>
    </main>
  );
}