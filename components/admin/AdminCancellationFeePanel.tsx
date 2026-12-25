"use client";
import { useRef, useState } from "react";

type Attempt = { id: string; status: string; amountCents: number; stripePaymentIntentId: string | null; stripeChargeId: string | null; createdAt: string };
type Audit = { id: string; adminId: string; action: string; reason: string; beforeStatus: string; afterStatus: string | null; outcome: string; createdAt: string; completedAt: string | null; evidence: unknown; result: unknown };
type Fee = { id: string; status: string; currency: string; feeAmountCents: number; capturedAmountCents: number | null;
  refundedAmountCents: number; processorFeeCents: number | null; driverNetCents: number | null;
  stripePaymentIntentId: string | null; stripeChargeId: string | null; stripeBalanceTransactionId: string | null;
  sourceRidePaymentId: string | null; originalPaymentType: string; policyVersion: string; policyAcceptedAt: string; cancelledAt: string;
  reviewReason: string | null; resolved: boolean; riderBlocked: boolean; unresolvedCount: number;
  recoveryAttempts: Attempt[]; adminActions: Audit[] };
type Payment = { paymentIntentId: string; attemptId: string | null; identityVerified: boolean; status: string; amountCents: number;
  receivedCents: number; capturableCents: number; chargeId: string | null; capturedCents: number | null;
  refundedCents: number | null; disputed: boolean | null; balanceTransactionId: string | null; processorFeeCents: number | null };
type Verification = { fingerprint: string; canReconcile: boolean; canWaive: boolean; releaseRequired: boolean; blockers: string[]; payments: Payment[] };
const money = (n: number | null) => n == null ? "Not recorded" : `$${(n / 100).toFixed(2)}`;
const date = (s: string | null) => s ? new Date(s).toLocaleString() : "-";
const btn = "rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium disabled:opacity-50";
export default function AdminCancellationFeePanel({ rideId, fee, onRefresh }: { rideId: string; fee: Fee; onRefresh: () => Promise<void> }) {
  const [verification, setVerification] = useState<Verification | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  async function run(action: "VERIFY" | "RECONCILE" | "WAIVE") {
    if (inFlight.current) return;
    if (action !== "VERIFY") {
      if (!verification || reason.trim().length < 5 || !(action === "WAIVE" ? verification.canWaive : verification.canReconcile)) return;
      const message = action === "WAIVE"
        ? `Waive ${money(fee.feeAmountCents)} without collecting it? ${verification.releaseRequired ? "Verified unpaid Stripe intents/holds will be canceled first. " : ""}No driver compensation will be created. This decision is audited.`
        : "Reconcile the verified existing cancellation payment? No new charge or payout will be initiated. This decision is audited.";
      if (!window.confirm(message)) return;
    }
    inFlight.current = true; setBusy(true); setError("");
    try {
      const res = await fetch(`/api/admin/rides/${encodeURIComponent(rideId)}/cancellation-fee`, { method: "POST", cache: "no-store",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(action === "VERIFY" ? { action } : {
          action, confirmed: true, reason: reason.trim(), fingerprint: verification!.fingerprint,
        }) });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Operation not confirmed.");
      if (action === "VERIFY") setVerification(data.result);
      else { setVerification(null); setReason(""); await onRefresh(); }
    } catch (e) { setVerification(null); setError(e instanceof Error ? e.message : "Operation not confirmed. Verify again."); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <section className="mt-4 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold text-slate-900">Cancellation fee resolution</h2><b className={fee.resolved ? "text-emerald-700" : "text-rose-700"}>{fee.status}</b></div>
    <p className="text-xs text-slate-600">Separate from the original ride fare. Local records until live verification. Actions require sandbox Stripe, confirmation and an audit reason. No direct payout.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      <div><b>Fee:</b> {money(fee.feeAmountCents)} {fee.currency.toUpperCase()}</div>
      <div><b>Recorded capture:</b> {money(fee.capturedAmountCents)}</div>
      <div><b>Recorded refund:</b> {money(fee.refundedAmountCents)}</div>
      <div><b>Processor fee:</b> {money(fee.processorFeeCents)}</div>
      <div><b>Driver compensation:</b> {fee.status === "WAIVED" ? "No collected fee" : fee.driverNetCents == null ? "Not yet allocated" : money(fee.driverNetCents)}</div>
      <div><b>Rider cancellation-fee restriction:</b> {fee.riderBlocked ? `Blocked (${fee.unresolvedCount} unresolved)` : "Clear"}</div>
      <div><b>Cancelled:</b> {date(fee.cancelledAt)}</div><div><b>Original method:</b> {fee.originalPaymentType}</div>
      <div><b>Policy:</b> {fee.policyVersion}</div><div><b>Consent:</b> {date(fee.policyAcceptedAt)}</div>
    </div>
    {fee.reviewReason && <p className="text-amber-800 break-all">Review: {fee.reviewReason}</p>}
    <div className="break-all text-xs"><b>Original PI:</b> {fee.stripePaymentIntentId ?? "Not recorded"}</div>
    <div className="break-all text-xs"><b>Effective recorded charge:</b> {fee.stripeChargeId ?? "Not recorded"} | <b>Balance transaction:</b> {fee.stripeBalanceTransactionId ?? "Not recorded"}</div>
    <h3 className="font-medium">Recovery history</h3>
    {!fee.recoveryAttempts.length && <p className="text-slate-600">No recovery attempts recorded.</p>}
    {fee.recoveryAttempts.map(a => <div key={a.id} className="rounded-lg border bg-white p-2 break-all"><b>{a.status}</b> | {money(a.amountCents)} | {date(a.createdAt)}<div className="text-xs">Attempt: {a.id} | PI: {a.stripePaymentIntentId ?? "Unlinked"} | Charge: {a.stripeChargeId ?? "-"}</div></div>)}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    <button data-hdriven-verify="cancellation" title="Check current Stripe information for this cancellation fee" style={{backgroundColor:"#4338ca",color:"white",border:"1px solid #3730a3",borderRadius:999,padding:"10px 18px",fontWeight:600,cursor:"pointer",boxShadow:"0 2px 4px #0002"}} type="button" className={btn} disabled={busy} onClick={() => void run("VERIFY")}>{busy ? "Working..." : "Check cancellation fee with Stripe"}</button>
    {verification && <div className="space-y-2 rounded-lg border bg-white p-3">
      <h3 className="font-semibold">Live verification (snapshot)</h3>
      {verification.payments.length === 0 && <p>No linked Stripe intents to retrieve. See eligibility and any blockers below.</p>}
      {verification.payments.map(p => <div key={`${p.attemptId ?? "original"}:${p.paymentIntentId}`} className="border-b pb-2 break-all">
        <b>{p.attemptId ? "Recovery" : "Original"}: {p.status}</b> | {p.identityVerified ? "Identity matched" : "Identity mismatch"}
        <div className="text-xs">PI: {p.paymentIntentId} | Charge: {p.chargeId ?? "-"}</div>
        <div>Authorized/intent: {money(p.amountCents)} | Received: {money(p.receivedCents)} | Capturable: {money(p.capturableCents)}</div>
        <div>Refunded: {money(p.refundedCents)} | Disputed: {p.disputed == null ? "No charge" : p.disputed ? "Yes" : "No"} | Processor fee: {money(p.processorFeeCents)}</div>
      </div>)}
      {verification.blockers.map((b,i) => <p key={i} className="text-amber-800">{b}</p>)}
      {!verification.canReconcile && !verification.canWaive && <p className="text-amber-800">No safe automated resolution available. Investigate before changing payment records.</p>}
      {(verification.canReconcile || verification.canWaive) && <>
        <label className="block font-medium">Required audit reason<textarea value={reason} maxLength={500} onChange={e => setReason(e.target.value)} rows={3} className="mt-1 block w-full rounded-lg border p-2 font-normal" /></label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btn} disabled={busy || !verification.canReconcile || reason.trim().length < 5} onClick={() => void run("RECONCILE")}>Reconcile verified payment</button>
          <button type="button" className={`${btn} text-rose-700`} disabled={busy || !verification.canWaive || reason.trim().length < 5} onClick={() => void run("WAIVE")}>{verification.releaseRequired ? "Release unpaid intents and waive fee" : "Waive unpaid fee"}</button>
        </div>
      </>}
    </div>}
    <h3 className="font-medium">Admin audit history (latest 50)</h3>
    {!fee.adminActions.length && <p className="text-slate-600">No Admin decisions recorded.</p>}
    {fee.adminActions.map(a => <div key={a.id} className="rounded-lg border bg-white p-2 break-all"><b>{a.action} / {a.outcome}</b> | {date(a.createdAt)}<div>{a.beforeStatus} to {a.afterStatus ?? "Unconfirmed"}</div><div>Admin: {a.adminId} | Completed: {date(a.completedAt)}</div><div className="whitespace-pre-wrap">Reason: {a.reason}</div><details><summary>Audit evidence</summary><pre className="overflow-auto text-xs">{JSON.stringify({ before: a.evidence, result: a.result }, null, 2)}</pre></details></div>)}
  </section>;
}
