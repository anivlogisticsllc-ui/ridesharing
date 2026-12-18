"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import type { BookingCancellationPolicy } from "@/lib/payments/rideCancellationBookingDisclosure";

export function useBookingCancellationPolicy() {
  const { data: session, status } = useSession();
  const accountId = (session?.user as { id?: string } | undefined)?.id ?? null;
  const [policy, setPolicy] = useState<BookingCancellationPolicy | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [balance, setBalance] = useState<{ accountId: string | null; blocked: boolean } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [balanceError, setBalanceError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setPolicy(null);
    setError(false);
    setBalanceError(false);
    setBalance(null);
    void (async () => {
      try {
        const res = await fetch("/api/rider/cancellation-policy", { cache: "no-store", signal: controller.signal });
        const data = await res.json();
        const p = data?.policy;
        if (!res.ok || data?.ok !== true || !p || !(p.enabled === false ||
            (p.enabled === true && p.paymentType === "ANY" && p.feeCents === 300 &&
             typeof p.version === "string" && p.version.length > 0))) throw new Error("Invalid policy");
        if (!controller.signal.aborted) setPolicy(p);
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    })();
    void (async () => {
      try {
        const res = await fetch("/api/rider/cancellation-balance", { cache: "no-store", signal: controller.signal });
        if (res.status === 401 || res.status === 403) { if (!controller.signal.aborted) setBalance({ accountId, blocked: false }); return; }
        const result = await res.json();
        if (!res.ok || result?.ok !== true || typeof result.blocked !== "boolean") throw new Error("Invalid balance");
        if (!controller.signal.aborted) setBalance({ accountId, blocked: result.blocked });
      } catch { if (!controller.signal.aborted) setBalanceError(true); }
    })();
    return () => controller.abort();
  }, [attempt, accountId, status]);
  const balanceReady = status !== "loading" && balance !== null && balance.accountId === accountId;
  const blocked = balanceReady && balance.blocked;
  async function verify() {
    if (verifying) return;
    setVerifying(true);
    try {
      const res = await fetch("/api/rider/cancellation-balance", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "verify" }) });
      if (!res.ok) throw new Error("Verification failed");
      setAttempt(n => n + 1);
    } catch { setBalanceError(true); }
    finally { setVerifying(false); }
  }
  return { policy, error, blocked, balanceError, balanceReady, verifying, verify, retry: () => setAttempt((n) => n + 1) };
}

export function bookingCancellationConsent(policy: BookingCancellationPolicy | null, paymentType: "CARD" | "CASH") {
  return policy?.enabled
    ? { accepted: true, version: policy.version, feeCents: policy.feeCents, paymentType }
    : undefined;
}

export function BookingCancellationNotice({ policy, error, retry, blocked, balanceError, balanceReady, verifying, verify }: ReturnType<typeof useBookingCancellationPolicy> & { paymentType: "CARD" | "CASH" }) {
  if (blocked) return <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
    A previous cancellation fee is unresolved. New ride requests are blocked until it is resolved.
    <div className="mt-2">If the fee remains unresolved after verification, contact support. Updating your card alone does not settle the fee.</div>
    <div className="mt-2 flex flex-wrap gap-3"><a href="/account/billing" className="underline">Account billing</a><button type="button" disabled={verifying} onClick={() => void verify()} className="underline">{verifying ? "Checking payment..." : "Verify payment status"}</button></div>
    {balanceError && <p className="mt-1">Unable to verify payment. Please try again.</p>}
  </div>;
  if (balanceError) return <div role="status" className="text-xs text-slate-600">Unable to verify your cancellation balance. <button type="button" onClick={retry} className="underline">Retry</button></div>;
  if (!balanceReady) return <div role="status" className="text-xs text-slate-600">Checking cancellation balance...</div>;
  if (!policy) return <div role="status" className="text-xs text-slate-600">
    {error ? <>Unable to load the cancellation policy. <button type="button" onClick={retry} className="underline">Retry</button></> : "Checking cancellation policy..."}
  </div>;
  if (!policy.enabled) return null;
  return <p className="text-xs text-slate-600">A $3.00 cancellation fee applies after driver acceptance and before trip start, subject to applicable exceptions. The fee is charged to your card; by requesting this ride you accept this policy.</p>;
}
