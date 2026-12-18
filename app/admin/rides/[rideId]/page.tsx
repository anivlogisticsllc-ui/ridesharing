// app/admin/rides/[rideId]/page.tsx
"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { adminPaymentStateLabels, type AdminRidePayment } from "@/lib/payments/adminRidePaymentView";
import { isAwaitingDriverAuthorization } from "@/lib/payments/adminRidePaymentView";
import AdminCancellationFeePanel from "@/components/admin/AdminCancellationFeePanel";

type ApiGetResponse =
  | { ok: true; ride: any }
  | { ok: false; error: string };

type ApiActionResponse =
  | { ok: true; ride: any }
  | { ok: false; error: string };

type TimelineItem = { label: string; value: string };

function dt(s: string | null | undefined) {
  if (!s) return "-";
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleString();
}

function money(cents: number | null | undefined) {
  if (typeof cents !== "number" || !Number.isFinite(cents)) return "-";
  return `$${(cents / 100).toFixed(2)}`;
}

function yn(v: any) {
  return v ? "Yes" : "No";
}

function cents(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

function buildPaymentTimeline(b: any): TimelineItem[] {
  if (!b) return [{ label: "Booking", value: "No booking found" }];

  const items: TimelineItem[] = [];

  const original = b.originalPaymentType ?? "-";
  const current = b.paymentType ?? "-";

  items.push({ label: "Original payment selection", value: String(original) });
  items.push({ label: "Current payment type", value: String(current) });

  const obps = typeof b.originalCashDiscountBps === "number" ? b.originalCashDiscountBps : null;
  const cbps = typeof b.cashDiscountBps === "number" ? b.cashDiscountBps : null;

  if (obps != null) {
    items.push({
      label: "Original cash discount",
      value: `${(obps / 100).toFixed(2)}%`,
    });
  }

  if (cbps != null) {
    items.push({
      label: "Current cash discount",
      value: `${(cbps / 100).toFixed(2)}%`,
    });
  }

  items.push({ label: "Base amount", value: money(b.baseAmountCents) });
  items.push({ label: "Discount", value: money(b.discountCents) });
  items.push({ label: "Final amount", value: money(b.finalAmountCents) });

  items.push({ label: "Cash not paid at", value: dt(b.cashNotPaidAt) });

  const reporter =
    b.cashNotPaidReportedBy?.email ??
    b.cashNotPaidReportedBy?.name ??
    b.cashNotPaidReportedById ??
    b.cashNotPaidByUserId ??
    "-";

  items.push({ label: "Cash not paid reported by", value: String(reporter) });
  items.push({
    label: "Driver/Admin note",
    value: b.cashNotPaidNote ? String(b.cashNotPaidNote) : "-",
  });

  items.push({ label: "Cash discount revoked at", value: dt(b.cashDiscountRevokedAt) });
  items.push({
    label: "Cash discount revoked reason",
    value: b.cashDiscountRevokedReason ? String(b.cashDiscountRevokedReason) : "-",
  });

  items.push({ label: "Fallback card charged at", value: dt(b.fallbackCardChargedAt) });
  items.push({
    label: "Stripe PaymentIntent",
    value: b.stripePaymentIntentId ? String(b.stripePaymentIntentId) : "-",
  });
  items.push({
    label: "Stripe PI status",
    value: b.stripePaymentIntentStatus ? String(b.stripePaymentIntentStatus) : "-",
  });

  items.push({ label: "Booking created", value: dt(b.createdAt) });
  items.push({ label: "Booking updated", value: dt(b.updatedAt) });

  return items;
}

export default function AdminRideDetailPage() {
  const router = useRouter();
  const params = useParams();

  const rideId = useMemo(() => {
    const raw = (params as any)?.rideId;
    return typeof raw === "string" ? decodeURIComponent(raw) : "";
  }, [params]);

  const [loading, setLoading] = useState(true);
  const [acting, setActing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ride, setRide] = useState<any>(null);

  async function load() {
    if (!rideId) return;

    try {
      setLoading(true);
      setError(null);

      const res = await fetch(`/api/admin/rides/${encodeURIComponent(rideId)}`, {
        cache: "no-store",
      });

      const data = (await res.json().catch(() => null)) as ApiGetResponse | null;
      if (!res.ok || !data || !("ok" in data) || !data.ok) {
        throw new Error((data as any)?.error || `Failed (HTTP ${res.status})`);
      }

      setRide(data.ride);
    } catch (e: any) {
      setError(e?.message || "Failed to load ride.");
      setRide(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!rideId) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rideId]);

  async function adminAction(
    action: "MARK_CASH_NOT_PAID" | "REVOKE_CASH_DISCOUNT" | "CHARGE_FALLBACK_CARD"
  ) {
    if (!rideId || ride?.status !== "COMPLETED" || ride?.latestBooking?.status !== "COMPLETED") return;
    if (action === "CHARGE_FALLBACK_CARD") return;

    try {
      setActing(true);
      setError(null);

      const res = await fetch(`/api/admin/rides/${encodeURIComponent(rideId)}/actions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ action }),
      });

      const data = (await res.json().catch(() => null)) as ApiActionResponse | null;
      if (!res.ok || !data || !("ok" in data) || !data.ok) {
        throw new Error((data as any)?.error || `Action failed (HTTP ${res.status})`);
      }

      await load();
    } catch (e: any) {
      setError(e?.message || "Action failed.");
    } finally {
      setActing(false);
    }
  }

  if (!rideId) {
    return (
      <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
        <div className="mx-auto max-w-4xl px-4 py-10">
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-700 shadow-sm">
            Missing rideId.
          </div>
        </div>
      </main>
    );
  }

  const b = ride?.latestBooking ?? null;
  const timeline = buildPaymentTimeline(b);

  const dispute = ride?.latestRefundedDispute ?? ride?.dispute ?? null;

  const originallyCash = (b?.originalPaymentType ?? b?.paymentType) === "CASH";
  const hasCashIssue = Boolean(b?.cashNotPaidAt);
  const revoked = Boolean(b?.cashDiscountRevokedAt);
  const charged = Boolean(b?.fallbackCardChargedAt);

  const originalFallbackChargeCents = cents(b?.finalAmountCents);
  const refundAmountCents = cents(dispute?.refundAmountCents);
  const refundedAfterDispute = Boolean(dispute?.refundIssued && refundAmountCents > 0);
  const netCardResultCents = originalFallbackChargeCents >= refundAmountCents ? originalFallbackChargeCents - refundAmountCents : null;

  const payments: AdminRidePayment[] = Array.isArray(ride?.payments) ? ride.payments : [];
  const transactions: { id: string; driverId: string; grossAmountCents: number; serviceFeeCents: number; netAmountCents: number; status: string }[] = Array.isArray(ride?.transactions) ? ride.transactions : [];
  const bookingReferences: { id: string; riderId: string; status: string; stripePaymentIntentId: string | null }[] = Array.isArray(ride?.bookingReferences) ? ride.bookingReferences : [];

  const completedCashBooking = originallyCash && ride?.status === "COMPLETED" && b?.status === "COMPLETED";
  const showAdminActions = completedCashBooking && (!charged || (!revoked && hasCashIssue));
  const cancelledBeforeMeter = ride?.status === "CANCELLED" && !ride.tripStartedAt && !ride.tripCompletedAt;
  const noRecordedCancellationPayment = cancelledBeforeMeter && !ride?.cancellationFee && payments.length === 0 && transactions.length === 0 &&
    b?.status === "CANCELLED" && bookingReferences.length > 0 &&
    bookingReferences.every(ref => ref.status === "CANCELLED" && !ref.stripePaymentIntentId) &&
    !b.stripePaymentIntentId && !b.stripePaymentIntentStatus && !b.fallbackCardChargedAt && !b.cashNotPaidAt;
  const cancelledCashWithoutPayment = noRecordedCancellationPayment && originallyCash && b?.paymentType === "CASH";
  const cancelledUnassignedCard = noRecordedCancellationPayment && b?.paymentType === "CARD" && !ride?.driver && !ride?.driverId;

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <div className="mx-auto max-w-4xl space-y-4 px-4 py-10">
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => router.back()}
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50"
          >
            Back
          </button>

          <button
            type="button"
            onClick={load}
            className="rounded-full border border-slate-900 bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
            disabled={loading}
            title="Reload"
          >
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">Loading…</div>
        ) : error ? (
          <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 text-rose-700 shadow-sm">
            {error}
          </div>
        ) : !ride ? null : (
          <>
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h1 className="text-xl font-semibold text-slate-900">Ride {ride.id}</h1>
              <p className="mt-1 text-sm text-slate-600">
                {ride.originCity} → {ride.destinationCity}
              </p>

              <div className="mt-4 grid gap-2 text-sm">
                <div><b>Status:</b> {ride.status}</div>
                <div><b>Departure:</b> {dt(ride.departureTime)}</div>
                <div><b>Trip started:</b> {dt(ride.tripStartedAt)}</div>
                <div><b>Trip completed:</b> {dt(ride.tripCompletedAt)}</div>
                {ride.status === "CANCELLED" && <div><b>Cancelled:</b> {dt(ride.cancelledAt)}</div>}
                <div><b>Created:</b> {dt(ride.createdAt)}</div>
                <div><b>Updated:</b> {dt(ride.updatedAt)}</div>
                <div><b>Distance:</b> {ride.distanceMiles ?? "-"}</div>
                <div><b>Passengers:</b> {ride.passengerCount ?? "-"}</div>
                <div><b>Recorded ride amount:</b> {money(ride.totalPriceCents)}</div>
                <div><b>Rider:</b> {ride.rider?.email ?? ride.rider?.name ?? "-"}</div>
                <div><b>Driver:</b> {ride.driver?.email ?? ride.driver?.name ?? "-"}</div>
              </div>

              <h2 className="mt-6 text-sm font-semibold text-slate-900">Payment timeline</h2>
              <div className="mt-2 overflow-auto rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="grid gap-2 text-sm">
                  {timeline.map((t, idx) => (
                    <div key={`${t.label}-${idx}`} className="flex flex-wrap gap-2">
                      <span className="w-[220px] text-slate-600">{t.label}</span>
                      <span className="font-medium text-slate-900">{t.value}</span>
                    </div>
                  ))}
                </div>
              </div>

              <section className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
                <h2 className="font-semibold text-slate-900">Payment reconciliation (read-only)</h2>
                <p className="mt-1 text-xs text-slate-600">Local database records, not live Stripe verification. The recorded capture amount is inferred from the stored final total only when capture evidence is present. Payout eligibility requires the driver payout ledger.</p>
                    {payments.length === 0 ? (
                      ride.cancellationFee ? (
                        <p className="mt-3 text-slate-600">Cancellation fee recorded separately below. No ordinary RidePayment record.</p>
                      ) : isAwaitingDriverAuthorization(ride) ? (
                        <p className="mt-3 text-slate-600">
                          Awaiting driver acceptance. Card pre-authorization
                          will be requested when a driver accepts this ride.
                        </p>
                      ) : cancelledCashWithoutPayment ? (
                        <p className="mt-3 text-slate-600">Cash ride cancelled before meter start. No payment recorded.</p>
                      ) : cancelledUnassignedCard ? (
                        <p className="mt-3 text-slate-600">Cancelled without an assigned driver. No card authorization recorded locally.</p>
                      ) : (
                        <p className="mt-3 text-amber-800">
                          No RidePayment records found. {cancelledBeforeMeter ? "Verify any outstanding payment references before taking action." : ""}
                        </p>
                      )
                    ) : null}
                {payments.map(p => {
                  const recordedCancellation = p.state === "CANCELED" && Boolean(p.canceledAt) &&
                    !p.capturedAt && !p.stripeChargeId && p.refunds.length === 0 && p.disputes.length === 0 &&
                    (p.capturedAmountCents === null || p.capturedAmountCents === 0);
                  const unresolvedCancellation = cancelledBeforeMeter && p.state === "REVIEW" &&
                    (p.status === "AUTHORIZED" || p.status === "PENDING") && !p.capturedAt &&
                    !p.stripeChargeId && p.refunds.length === 0 && p.disputes.length === 0;
                  return (
                  <div key={p.id} className="mt-3 rounded-xl border border-slate-200 bg-white p-3">
                    <div className="flex flex-wrap justify-between gap-2">
                      <b>{p.provider} / {p.paymentType ?? "Unknown"}</b>
                      <span className={p.state === "UNCAPTURED" || p.state === "REVIEW" ? "font-semibold text-rose-700" : "font-semibold"}>{p.cashPayment && p.status === "SUCCEEDED"
                          ? "Cash collected (recorded)"
                          : recordedCancellation ? "Authorization cancelled (recorded)"
                          : unresolvedCancellation ? "Authorization cancellation not confirmed"
                          : p.status === "CANCELLATION_FEE_CAPTURED" && p.state === "OTHER" && ride.cancellationFee ? "Cancellation fee captured (recorded)" : adminPaymentStateLabels[p.state]}</span>
                    </div>
                    <div className="mt-3 grid gap-2 sm:grid-cols-2">
                      <div><b>{p.amountLabel}:</b> {money(p.amountCents)} {p.currency.toUpperCase()}</div>
                      <div><b>Final ride fare (recorded):</b> {money(p.finalFareCents)}</div>
                      <div>
                        <b>Captured total (recorded):</b>{" "}
                        {p.cashPayment
                          ? "Not applicable"
                          : recordedCancellation ? "No capture recorded" : p.status === "CANCELLATION_FEE_CAPTURED" ? "See cancellation fee record below" : money(p.capturedAmountCents)}
                      </div>
                      <div><b>Payment status:</b> {p.status}</div>
                      <div><b>Base fare:</b> {money(p.baseAmountCents)}</div>
                      <div><b>Discount:</b> {money(p.discountCents)}</div>
                      <div><b>Stored final amount:</b> {money(p.finalAmountCents)}</div>
                      <div><b>Tip:</b> {money(p.tipAmountCents)} / {p.tipStatus}</div>
                      <div><b>Created:</b> {dt(p.createdAt)}</div>
                      <div><b>Authorized at:</b> {dt(p.authorizedAt)}</div>
                      <div>
                        <b>
                          {p.cashPayment
                            ? "Cash payment recorded at:"
                            : "Captured at:"}
                        </b>{" "}
                        {dt(p.capturedAt)}
                      </div>
                      <div><b>Tip deadline:</b> {dt(p.tipEligibleUntil)} {p.deadlineExpired && p.tipStatus === "ELIGIBLE" ? <span className="text-rose-700">(expired)</span> : null}</div>
                      <div><b>Tip selected at:</b> {dt(p.tipSelectedAt)}</div>
                      <div><b>Tip skipped at:</b> {dt(p.tipSkippedAt)}</div>
                      <div><b>Failed at:</b> {dt(p.failedAt)}</div>
                      <div><b>Canceled at:</b> {dt(p.canceledAt)}</div>
                    </div>
                    {p.status === "AUTHORIZED" && !p.authorizedAt ? <p className="mt-2 text-amber-800">Authorization timestamp missing in database.</p> : null}
                    <div className="mt-2"><b>Payout:</b> {p.payoutNote}</div>
                    <div className="mt-2 break-all"><b>RidePayment ID:</b> {p.id}</div>
                    <div className="break-all"><b>Rider ID:</b> {p.riderId}</div>
                    <div className="break-all"><b>Stripe PaymentIntent:</b> {p.stripePaymentIntentId ?? "-"}</div>
                    <div className="break-all"><b>Stripe Charge:</b> {p.stripeChargeId ?? "-"}</div>
                    {p.stripePaymentIntentId ? <p className="mt-2 text-xs text-slate-600">Copy the PaymentIntent ID into the matching Stripe sandbox/live dashboard to verify the current authorization and capture state.</p> : null}
                    {p.refunds.map(r => <div key={r.id} className="mt-2 border-t border-slate-100 pt-2 break-all">Refund {r.id}: {money(r.amountCents)} {r.currency.toUpperCase()} ({r.status}), {dt(r.createdAt)}. Processor fee lost: {money(r.processorFeeLostCents)}. Stripe reference: {r.providerRef ?? "-"}</div>)}
                    {p.disputes.map(d => <div key={d.id} className="mt-1 break-all">Dispute {d.id}: {d.status}</div>)}
                    <details className="mt-2"><summary className="cursor-pointer text-slate-600">Recorded payment fields</summary><pre className="mt-2 overflow-auto rounded bg-slate-900 p-2 text-xs text-slate-100">{JSON.stringify(p, null, 2)}</pre></details>
                  </div>
                  );
                })}
                <h3 className="mt-4 font-semibold">Booking references</h3>
                {bookingReferences.map(b => <div key={b.id} className="mt-1 break-all text-xs">{b.id} ({b.status}){b.stripePaymentIntentId ? ` / ${b.stripePaymentIntentId}` : ""}</div>)}
              </section>

              {ride.cancellationFee && <AdminCancellationFeePanel key={`${ride.id}:${ride.cancellationFee.updatedAt}`} rideId={ride.id} fee={ride.cancellationFee} onRefresh={load} />}

              <section className="mt-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
                <h2 className="font-semibold text-slate-900">Recorded driver transactions</h2>
                <p className="mt-1 text-xs text-slate-600">Stored transaction amounts only. These are not proof of card capture or a payout quote; cash-preserved and dispute adjustments are calculated in the driver payout ledger.</p>
                {transactions.length === 0 ? <p className="mt-2 text-slate-600">No transaction record found.</p> : null}
                {transactions.map(t => <div key={t.id} className="mt-3 rounded-xl border border-slate-200 bg-white p-3"><div className="break-all text-xs">{t.id} / {t.status}</div><div className="mt-2 grid gap-2 sm:grid-cols-3"><div><b>Gross:</b> {money(t.grossAmountCents)}</div><div><b>Platform fee:</b> {money(t.serviceFeeCents)}</div><div><b>Recorded net:</b> {money(t.netAmountCents)}</div></div></div>)}
              </section>

              {refundedAfterDispute ? (
                <div className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950">
                  <h2 className="text-sm font-semibold text-emerald-900">Refund after dispute</h2>

                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <div><b>Dispute ID:</b> {dispute?.id ?? "-"}</div>
                    <div><b>Dispute status:</b> {dispute?.status ?? "-"}</div>
                    <div><b>Refund recorded:</b> Yes</div>
                    <div><b>Refund amount:</b> -{money(refundAmountCents)}</div>
                    <div><b>Refund issued at:</b> {dt(dispute?.refundIssuedAt)}</div>
                    <div><b>Resolved at:</b> {dt(dispute?.resolvedAt)}</div>
                  </div>

                  <div className="mt-3 rounded-xl border border-emerald-200 bg-white/80 p-3">
                    <div className="flex items-center justify-between">
                      <span>Recorded booking fallback amount</span>
                      <span className="font-semibold">{money(originalFallbackChargeCents)}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between">
                      <span>Refund after dispute</span>
                      <span className="font-semibold">-{money(refundAmountCents)}</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between border-t border-emerald-200 pt-2">
                      <span className="font-semibold">Net card result</span>
                      <span className="font-semibold">{netCardResultCents === null ? "Requires review" : money(netCardResultCents)}</span>
                    </div>
                  </div>

                  {dispute?.adminNotes ? (
                    <div className="mt-3 rounded-xl border border-emerald-200 bg-white/80 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-emerald-800">
                        Admin notes
                      </p>
                      <p className="mt-1 whitespace-pre-wrap">{String(dispute.adminNotes)}</p>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-medium text-slate-800">
                  Latest booking (raw)
                </summary>
                <pre className="mt-2 overflow-auto rounded-xl bg-slate-900 p-3 text-xs text-slate-100">
{JSON.stringify(ride.latestBooking, null, 2)}
                </pre>
              </details>
            </div>

            {showAdminActions ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="text-sm font-semibold text-slate-900">Admin actions</h2>
                <p className="mt-1 text-sm text-slate-600">
                  These are rarely used. Normally the driver reports a cash refusal, then an admin
                  confirms or reconciles.
                </p>

                <div className="mt-3 grid gap-2 text-sm text-slate-700">
                  <div><b>Originally CASH:</b> {yn(originallyCash)}</div>
                  <div><b>Cash not paid reported:</b> {yn(hasCashIssue)}</div>
                  <div><b>Discount revoked:</b> {yn(revoked)}</div>
                  <div><b>Fallback card charged:</b> {yn(charged)}</div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={acting || hasCashIssue}
                    onClick={() => adminAction("MARK_CASH_NOT_PAID")}
                    className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                  >
                    Mark cash not paid
                  </button>

                  <button
                    type="button"
                    disabled={acting || revoked}
                    onClick={() => adminAction("REVOKE_CASH_DISCOUNT")}
                    className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
                  >
                    Revoke cash discount
                  </button>

                  <button
                    type="button"
                    disabled
                    title="Admin fallback charging is not implemented"
                    className="rounded-full border border-slate-900 bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                  >
                    Charge fallback card
                  </button>
                </div>
                <p className="mt-2 text-xs text-slate-600">Admin fallback charging is not implemented. This control remains disabled.</p>
              </div>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
