"use client";

import { useEffect, useId, useRef, useState } from "react";
import { isRiderCancellationQuote, type RiderCancellationQuote, type RiderCancellationConfirmation } from "@/lib/rides/riderCancellationQuote";

type CancellableRide = {
  rideStatus: string;
  status: string;
  tripStartedAt?: string | null;
  tripCompletedAt?: string | null;
};

export function canCancelRiderRide(ride: CancellableRide): boolean {
  return (ride.rideStatus === "OPEN" || ride.rideStatus === "ACCEPTED") &&
    !ride.tripStartedAt && !ride.tripCompletedAt &&
    (ride.status === "PENDING" || ride.status === "CONFIRMED" || ride.status === "ACCEPTED");
}

type Props = {
  bookingId: string;
  rideId: string;
  onKeepRide: () => void;
  onConfirm: (confirmation: RiderCancellationConfirmation) => void;
};

export function RideCancellationDialog({ bookingId, rideId, onKeepRide, onConfirm }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const keepRideRef = useRef<HTMLButtonElement>(null);
  const decidedRef = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const [quote, setQuote] = useState<RiderCancellationQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const currentQuote = quote?.bookingId === bookingId && quote.rideId === rideId ? quote : null;
  const accepted = currentQuote?.rideStatus === "ACCEPTED";
  const amount = currentQuote ? `$${(currentQuote.feeAmountCents / 100).toFixed(2)}` : null;

  useEffect(() => {
    const controller = new AbortController();
    setQuote(null);
    setQuoteError(null);
    async function loadQuote() {
      try {
        const response = await fetch("/api/rider/bookings/cancel", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ bookingId, quoteOnly: true }),
          signal: controller.signal,
          cache: "no-store",
        });
        const data = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        if (!response.ok || data?.ok !== true || !isRiderCancellationQuote(data.quote) ||
            data.quote.bookingId !== bookingId || data.quote.rideId !== rideId) {
          setQuoteError(typeof data?.error === "string" ? data.error : "Cancellation terms could not be verified. Close and try again.");
          return;
        }
        setQuote(data.quote);
      } catch {
        if (!controller.signal.aborted) setQuoteError("Cancellation terms could not be verified. Close and try again.");
      }
    }
    void loadQuote();
    return () => controller.abort();
  }, [bookingId, rideId]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    keepRideRef.current?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  function decide(confirm: boolean) {
    if (decidedRef.current || (confirm && !currentQuote)) return;
    decidedRef.current = true;
    dialogRef.current?.close();
    if (confirm && currentQuote) onConfirm({ ...currentQuote, accepted: true });
    else onKeepRide();
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); decide(false); }}
      style={{
        width: "min(420px, calc(100% - 32px))", maxWidth: "100%",
        border: "1px solid #e5e7eb", borderRadius: 16, padding: 20,
        background: "#fff", color: "#111827", margin: "auto",
        boxShadow: "0 20px 40px rgba(15,23,42,0.2)", boxSizing: "border-box",
      }}
    >
      <h2 id={titleId} style={{ fontSize: 20, fontWeight: 700, margin: "0 0 12px" }}>
        {accepted ? "Cancel accepted ride?" : "Cancel ride?"}
      </h2>
      <div id={descriptionId} style={{ fontSize: 14, lineHeight: 1.5 }}>
        {quoteError ? <p role="alert" style={{ color: "#991b1b" }}>{quoteError}</p> :
          !currentQuote ? <p role="status">Checking cancellation terms...</p> : <>
          {accepted && <p style={{ margin: "0 0 12px" }}>Your driver has accepted your ride and may be on the way.</p>}
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "12px 0", borderTop: "1px solid #e5e7eb", borderBottom: "1px solid #e5e7eb" }}>
            <span>Cancellation fee</span>
            <strong>{amount}</strong>
          </div>
          <p style={{ margin: "12px 0" }}>
            {currentQuote.feeAmountCents > 0 ? `A ${amount} cancellation fee will be charged to your card if you proceed.` : "No cancellation fee will apply."}
          </p>
          <p style={{ margin: "0 0 16px" }}>Do you want to cancel this ride? This cannot be undone.</p>
        </>}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <button ref={keepRideRef} type="button" onClick={() => decide(false)}
          style={{ padding: "10px 14px", borderRadius: 999, border: "1px solid #d1d5db", background: "#fff", color: "#111827", fontWeight: 600, cursor: "pointer" }}>
          No, keep ride
        </button>
        <button type="button" disabled={!currentQuote} onClick={() => decide(true)}
          style={{ padding: "10px 14px", borderRadius: 999, border: "1px solid #b91c1c", background: "#b91c1c", color: "#fff", fontWeight: 700, cursor: currentQuote ? "pointer" : "not-allowed", opacity: currentQuote ? 1 : 0.5 }}>
          Yes, cancel ride
        </button>
      </div>
    </dialog>
  );
}
