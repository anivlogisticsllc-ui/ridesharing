"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";

type Fee = { id: string; status: string; amountCents: number; currency: string; capturedAmountCents: number | null;
  refundedAmountCents: number; cancelledAt: string; route: { originCity: string | null; destinationCity: string | null };
  originalPaymentType: string; resolved: boolean; recoveryOffered: boolean };
type Balance = { ok: true; blocked: boolean; unresolvedCount: number; collectionEnabled: boolean;
  card: { id: string; brand: string | null; last4: string } | null; fees: Fee[] };
const format = (cents: number, currency: string) => new Intl.NumberFormat(undefined, { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
export default function CancellationFeeBilling({ onPaymentUpdated }: { onPaymentUpdated?: () => void }) {
  const [data, setData] = useState<Balance | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  async function refresh() {
    const res = await fetch("/api/rider/cancellation-balance", { cache: "no-store" });
    const next = await res.json();
    if (!res.ok || !next.ok) throw new Error(next.error || "Unable to load cancellation fees.");
    setData(next);
  }
  useEffect(() => { refresh().catch(e => setError(e.message)); }, []);
  async function submit(action: "verify" | "pay", fee?: Fee) {
    if (inFlight.current) return;
    const card = data?.card;
    if (action === "pay" && (!fee || !card || !data?.collectionEnabled || !fee.recoveryOffered || fee.resolved)) return;
    if (action === "pay" && !window.confirm(`Pay ${format(fee!.amountCents, fee!.currency)} for this cancellation? An eligible original authorization will be used first. Otherwise your saved card ending ${card!.last4} will be charged only after earlier payment attempts are verified.`)) return;
    inFlight.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const res = await fetch("/api/rider/cancellation-balance", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(action === "pay" ? { action, feeId: fee!.id, cardId: card!.id, confirmed: true, requestId: crypto.randomUUID() } : { action }) });
      const next = await res.json();
      if (!res.ok || !next.ok) throw new Error(next.error || "Unable to verify payment.");
      setData(next);
      onPaymentUpdated?.();
      setMessage(next.blocked ? "One or more cancellation fees remain unresolved. If payment was not confirmed, manage your card or contact support." : "No unresolved cancellation fees. The cancellation-fee booking restriction has been removed.");
    } catch (e) { setError(e instanceof Error ? e.message : "Payment status is uncertain. Verify before trying again."); }
    finally { inFlight.current = false; setBusy(false); }
  }
  if (!data && !error) return <p className="text-sm text-slate-500">Loading cancellation fees...</p>;
  if (data && !data.blocked && !error && !message) return null;
  return <section className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <h2 className="font-semibold text-slate-900">Outstanding cancellation fees</h2>
    <p className="text-xs text-slate-500">Payment history is shown in Ride payments below. Only verified payments or authorized resolution remove the booking restriction.</p>
    {data?.blocked && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
      {data.unresolvedCount} unresolved cancellation fee(s). New ride requests are blocked until resolved.
    </div>}
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    {data?.blocked && <div className="flex flex-wrap items-center gap-3 text-sm">
      <span>{data.card ? `${data.card.brand || "Card"} ending ${data.card.last4}` : "No confirmed default saved card"}</span>
      <Link className="underline" href="/account/billing/payment-method">Manage cards</Link>
      <button type="button" disabled={busy} onClick={() => void submit("verify")} className="rounded-full border px-3 py-1 disabled:opacity-50">Verify payment status</button>
      {!data.collectionEnabled && <span className="text-slate-500">Collection is currently disabled.</span>}
    </div>}
    {!data && <button type="button" onClick={() => void refresh().catch(e => setError(e.message))} className="rounded-full border px-3 py-1 text-sm">Reload</button>}
    {data?.fees.filter(f => !f.resolved).map(f => <div key={f.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-sm">
      <div><p className="font-medium">{f.route.originCity || "Unknown"} to {f.route.destinationCity || "Unknown"}</p>
        <p className="text-xs text-slate-500">{new Date(f.cancelledAt).toLocaleString()} | Original ride: {f.originalPaymentType}</p>
        <p>{f.status === "WAIVED" ? "Waived" : f.resolved ? "Payment verified" : "Unresolved - verification required"}</p>
        {f.capturedAmountCents != null && <p className="text-xs">Recorded capture: {format(f.capturedAmountCents, f.currency)}{f.refundedAmountCents > 0 ? ` | Refunded: ${format(f.refundedAmountCents, f.currency)}` : ""}</p>}
      </div>
      <div className="text-right"><p className="font-semibold">Fee: {format(f.amountCents, f.currency)}</p>
        {!f.resolved && f.recoveryOffered && data?.card && data?.collectionEnabled && <button type="button" disabled={busy} onClick={() => void submit("pay", f)} className="mt-1 rounded-full bg-indigo-600 px-3 py-1 text-white disabled:opacity-50">Pay {format(f.amountCents, f.currency)}</button>}
      </div>
    </div>)}
  </section>;
}
