// components/driver/TripMeter.tsx
"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type RideStatus = "OPEN" | "FULL" | "ACCEPTED" | "IN_ROUTE" | "COMPLETED";
type PaymentType = "CARD" | "CASH";
type MeterSnapshot = {
  rideId: string;
  startedAt: string;
  stoppedAt: string | null;
  running: boolean;
  elapsedSeconds: number;
  distanceMiles: number;
  fareCents: number;
};
type MeterResponse =
  | { ok: true; meter: MeterSnapshot }
  | { ok: false; error: string };

type TripMeterProps = {
  rideId?: string | null;
  status: RideStatus;
  tripStartedAt: string | Date | null;
  tripCompletedAt: string | Date | null;
  onStartRide: () => Promise<void> | void;
  onCompleteRide: (summary: {
    elapsedSeconds: number;
    distanceMiles: number;
    fareCents: number;
  }) => Promise<void> | void;
  paymentType?: PaymentType | null;
  cashDiscountBps?: number | null;
  initialDistanceMiles?: number | null;
  initialFareCents?: number | null;
  // Retained for compatibility with existing callers. Rates come from the server.
  baseFare?: number;
  perMinute?: number;
  perMile?: number;
};

function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${pad(hours)}:${pad(minutes)}:${pad(remainder)}`
    : `${pad(minutes)}:${pad(remainder)}`;
}
function formatMoney(cents: number): string {
  return `$${(Math.max(0, Math.round(cents)) / 100).toFixed(2)}`;
}
function discountLabel(bps: number | null): string {
  if (!bps || bps <= 0) return "";
  const percent = bps / 100;
  return ` (-${Number.isInteger(percent) ? percent : percent.toFixed(1)}%)`;
}

export function TripMeter({
  rideId = null,
  status,
  tripStartedAt: _tripStartedAt,
  tripCompletedAt: _tripCompletedAt,
  onStartRide,
  onCompleteRide,
  paymentType = null,
  cashDiscountBps = null,
  initialDistanceMiles = null,
  initialFareCents = null,
}: TripMeterProps) {
  const isActive = status === "IN_ROUTE";
  const isCompleted = status === "COMPLETED";
  const showCash = paymentType === "CASH";
  const [meter, setMeter] = useState<MeterSnapshot | null>(null);
  const [loadingMeter, setLoadingMeter] = useState(false);
  const [meterError, setMeterError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const completingRef = useRef(false);

  const meterUrl = useMemo(() =>
    rideId ? `/api/driver/meter?rideId=${encodeURIComponent(rideId)}` : null,
    [rideId]
  );

  // No local fare or distance calculation. Each snapshot comes from the server.
  useEffect(() => {
    setMeter(null);
    setMeterError(null);
    if (!meterUrl || (!isActive && !isCompleted)) return;
    let cancelled = false;
    let pending = false;
    const refresh = async () => {
      if (cancelled || pending || completingRef.current) return;
      pending = true;
      try {
        setLoadingMeter(true);
        const response = await fetch(meterUrl, { cache: "no-store" });
        const body = (await response.json()) as MeterResponse;
        if (cancelled) return;
        if (!response.ok || !body.ok) {
          setMeterError(body.ok ? "Meter request failed." : body.error);
          return;
        }
        setMeter(body.meter);
        setMeterError(null);
      } catch (error) {
        if (!cancelled) setMeterError(error instanceof Error ? error.message : "Meter unavailable.");
      } finally {
        pending = false;
        if (!cancelled) setLoadingMeter(false);
      }
    };
    void refresh();
    const interval = isActive ? window.setInterval(() => void refresh(), 2000) : null;
    return () => {
      cancelled = true;
      if (interval !== null) window.clearInterval(interval);
    };
  }, [meterUrl, isActive, isCompleted]);

  const elapsedSeconds = meter?.elapsedSeconds ?? 0;
  const distanceMiles = meter?.distanceMiles ??
    (isCompleted && typeof initialDistanceMiles === "number" ? initialDistanceMiles : 0);
  const grossFareCents = meter?.fareCents ??
    (isCompleted && typeof initialFareCents === "number" ? initialFareCents : 0);
  const cashDiscountCents = showCash && isCompleted && cashDiscountBps && cashDiscountBps > 0
    ? Math.round(grossFareCents * cashDiscountBps / 10000)
    : 0;
  const displayedFareCents = Math.max(0, grossFareCents - cashDiscountCents);

  async function handleStartClick() {
    if (isSubmitting || isActive || isCompleted) return;
    try {
      setIsSubmitting(true);
      await onStartRide();
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCompleteClick() {
    if (isSubmitting || completingRef.current || !isActive || !meterUrl) return;
    if (!window.confirm("Stop the meter and complete this ride?")) return;
    try {
      completingRef.current = true;
      setIsSubmitting(true);
      // Refresh once more for the display and callback. The completion API
      // must independently finalize the authoritative meter inside its transaction.
      const response = await fetch(meterUrl, { cache: "no-store" });
      const body = (await response.json()) as MeterResponse;
      if (!response.ok || !body.ok || !body.meter.running) {
        setMeterError(body.ok ? "Meter is not running." : body.error);
        return;
      }
      setMeter(body.meter);
      setMeterError(null);
      await onCompleteRide({
        elapsedSeconds: body.meter.elapsedSeconds,
        distanceMiles: body.meter.distanceMiles,
        fareCents: body.meter.fareCents,
      });
    } catch (error) {
      setMeterError(error instanceof Error ? error.message : "Unable to complete ride.");
    } finally {
      completingRef.current = false;
      setIsSubmitting(false);
    }
  }

  if (isActive) return (
    <div className="rounded-xl bg-slate-900 p-3 text-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-emerald-200">Meter running · {paymentType}{showCash ? discountLabel(cashDiscountBps) : ""}</div>
          <div className="font-semibold tabular-nums">{meter ? formatDuration(elapsedSeconds)+" · "+distanceMiles.toFixed(2)+" mi · "+formatMoney(displayedFareCents) : "Updating…"}</div>
        </div>
        <button type="button" onClick={handleCompleteClick} disabled={isSubmitting || !meter || !!meterError}
          className="min-h-11 rounded-xl bg-rose-700 px-4 py-2 font-semibold text-white disabled:opacity-60">
          {isSubmitting ? "Completing…" : "Stop meter"}
        </button>
      </div>
      {meterError && <div role="alert" className="text-sm text-rose-200">{meterError}</div>}
      {showCash && <div className="text-xs">Cash discount applies at completion.</div>}
    </div>
  );

  const cardStyle: React.CSSProperties = {
    flex: 1, padding: 8, borderRadius: 6,
    background: "#fff", border: "1px dashed #e5e7eb",
  };
  return (
    <div style={{ border: "1px solid #e5e7eb", borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8, background: "#f9fafb" }}>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 600, textTransform: "uppercase", color: "#4b5563" }}>Live trip meter</span>
            {paymentType && <span style={{ fontSize: 11, fontWeight: 700, border: "1px solid #e5e7eb", borderRadius: 999, background: "#fff", padding: "2px 8px" }}>
              {paymentType}{showCash ? discountLabel(cashDiscountBps) : ""}
            </span>}
            {isActive && <span style={{ fontSize: 10, color: "#64748b" }}>{loadingMeter ? "refreshing..." : "server"}</span>}
          </div>
          <div style={{ fontSize: 11, color: "#6b7280", marginTop: 4 }}>Base fare + elapsed time + recorded vehicle GPS distance.</div>
        </div>
        <div style={{ fontSize: 20, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{formatDuration(elapsedSeconds)}</div>
      </div>
      {meterError && <div role="alert" style={{ fontSize: 12, color: "#b91c1c" }}>{meterError}</div>}
      {isActive && !meter && !meterError && <div style={{ fontSize: 12, color: "#64748b" }}>Loading server meter...</div>}
      <div style={{ display: "flex", gap: 12, fontSize: 12 }}>
        <div style={cardStyle}>
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 4 }}>GPS distance</div>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{meter || isCompleted ? `${distanceMiles.toFixed(2)} miles` : "—"}</div>
          <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>Recorded vehicle movement only</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 4 }}>{isCompleted ? "Final fare" : "Estimated rider fare"}</div>
          <div style={{ fontSize: 14, fontWeight: 600 }}>{meter || isCompleted ? formatMoney(displayedFareCents) : "—"}</div>
          <div style={{ fontSize: 11, color: "#9ca3af", marginTop: 2 }}>Base + time + distance</div>
          {showCash && !isCompleted && <div style={{ fontSize: 11, color: "#64748b", marginTop: 6 }}>Cash discount applies at completion.</div>}
          {showCash && isCompleted && cashDiscountCents > 0 && <div style={{ fontSize: 11, color: "#64748b", marginTop: 6 }}>Cash discount: -{formatMoney(cashDiscountCents)}</div>}
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 4 }}>
        {(status === "OPEN" || status === "FULL" || status === "ACCEPTED") &&
          <button type="button" onClick={handleStartClick} disabled={isSubmitting} style={{ flex: 1, padding: "8px 12px", borderRadius: 6, border: "none", background: "#16a34a", color: "#fff", fontSize: 14, fontWeight: 600, cursor: isSubmitting ? "default" : "pointer" }}>
            {isSubmitting ? "Starting…" : "Start trip / Start meter"}
          </button>}
        {isCompleted && <span style={{ fontSize: 11, color: "#374151", background: "#e5e7eb", borderRadius: 999, padding: "4px 8px" }}>Trip completed</span>}
      </div>
    </div>
  );
}
