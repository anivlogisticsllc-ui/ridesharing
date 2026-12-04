"use client";

import { useEffect, useState } from "react";
import {
  bpsToPercentLabel,
  formatTripDuration,
  type PaymentType,
  type RideStatus,
} from "@/lib/trip-meter";

type RiderTripMeterProps = {
  rideId: string;
  status: RideStatus;
  paymentType?: PaymentType | null;
  cashDiscountBps?: number | null;
  driverName?: string | null;
  onRequestCompleteTrip?: () => Promise<void> | void;
  requestBusy?: boolean;
  requestSent?: boolean;
};

type MeterSnapshot = {
  rideId: string;
  elapsedSeconds: number;
  distanceMiles: number;
  fareCents: number;
  running: boolean;
};

type MeterResponse =
  | { ok: true; meter: MeterSnapshot }
  | { ok: false; error: string };

const readingStyle = {
  flex: 1,
  minWidth: 160,
  padding: 8,
  borderRadius: 8,
  background: "#f8fafc",
  border: "1px solid #e5e7eb",
};

const labelStyle = {
  fontSize: 11,
  color: "#6b7280",
  marginBottom: 4,
};

const valueStyle = {
  fontSize: 14,
  fontWeight: 700,
  color: "#111827",
};

export function RiderTripMeter({
  rideId,
  status,
  paymentType = null,
  cashDiscountBps = null,
  driverName = null,
  onRequestCompleteTrip,
  requestBusy = false,
  requestSent = false,
}: RiderTripMeterProps) {
  const [meter, setMeter] = useState<MeterSnapshot | null>(null);
  const isActive = status === "IN_ROUTE";
  const isCompleted = status === "COMPLETED";

  const snapshot =
    meter?.rideId === rideId &&
    (isActive || (isCompleted && !meter.running))
      ? meter
      : null;

  useEffect(() => {
    if (!rideId || (!isActive && !isCompleted)) return;

    const controller = new AbortController();
    let nextPoll: number | undefined;

    async function loadMeter() {
      let stopped = false;

      try {
        const response = await fetch(
          `/api/rider/meter?rideId=${encodeURIComponent(rideId)}`,
          { cache: "no-store", signal: controller.signal }
        );

        if (!response.ok) return;

        const data = (await response.json()) as MeterResponse;
        if (!data.ok || controller.signal.aborted) return;
        if (data.meter.rideId !== rideId) return;

        stopped = !data.meter.running;
        setMeter(data.meter);
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("Failed to load rider meter:", error);
        }
      } finally {
        if (!controller.signal.aborted && !stopped) {
          nextPoll = window.setTimeout(() => void loadMeter(), 2000);
        }
      }
    }

    void loadMeter();

    return () => {
      controller.abort();
      if (nextPoll !== undefined) window.clearTimeout(nextPoll);
    };
  }, [rideId, isActive, isCompleted]);

  const discountLabel =
    paymentType === "CASH" && cashDiscountBps != null && cashDiscountBps > 0
      ? ` (-${bpsToPercentLabel(cashDiscountBps)})`
      : "";

  return (
    <div
      style={{
        border: "1px solid #e5e7eb",
        borderRadius: 10,
        padding: 12,
        display: "flex",
        flexDirection: "column",
        gap: 8,
        background: "#ffffff",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <strong style={{ fontSize: 12, color: "#4b5563" }}>Ride meter</strong>

        {paymentType === "CASH" || paymentType === "CARD" ? (
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              padding: "2px 8px",
              borderRadius: 999,
              border: "1px solid #e5e7eb",
              background: "#f8fafc",
            }}
          >
            {paymentType}
            {discountLabel}
          </span>
        ) : null}

        {driverName ? (
          <span style={{ fontSize: 12, color: "#6b7280" }}>
            Driver: <strong>{driverName}</strong>
          </span>
        ) : null}

        <strong
          style={{
            marginLeft: "auto",
            fontSize: 20,
            fontVariantNumeric: "tabular-nums",
          }}
        >
          {snapshot
            ? formatTripDuration(snapshot.elapsedSeconds * 1000)
            : "—"}
        </strong>
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <div style={readingStyle}>
          <div style={labelStyle}>GPS distance</div>
          <div style={valueStyle}>
            {snapshot ? `${snapshot.distanceMiles.toFixed(2)} miles` : "—"}
          </div>
        </div>

        <div style={readingStyle}>
          <div style={labelStyle}>
            {isCompleted ? "Meter fare" : "Estimated fare"}
          </div>
          <div style={valueStyle}>
            {snapshot ? `$${(snapshot.fareCents / 100).toFixed(2)}` : "—"}
          </div>
        </div>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          marginTop: 4,
        }}
      >
        {isCompleted || isActive ? (
          <span
            style={{
              padding: "4px 8px",
              borderRadius: 999,
              fontSize: 11,
              fontWeight: 600,
              background: isCompleted ? "#e5e7eb" : "#dcfce7",
              color: isCompleted ? "#374151" : "#166534",
            }}
          >
            {isCompleted ? "Trip completed" : "Meter running"}
          </span>
        ) : null}

        {isActive && onRequestCompleteTrip ? (
          <button
            type="button"
            onClick={() => onRequestCompleteTrip()}
            disabled={requestBusy || requestSent}
            style={{
              marginLeft: "auto",
              padding: "8px 12px",
              borderRadius: 8,
              border: "1px solid #d1d5db",
              background: requestSent ? "#f3f4f6" : "#ffffff",
              color: requestSent ? "#6b7280" : "#111827",
              fontSize: 13,
              fontWeight: 600,
              cursor: requestBusy || requestSent ? "not-allowed" : "pointer",
            }}
          >
            {requestBusy
              ? "Sending..."
              : requestSent
                ? "Request sent"
                : "Complete Trip"}
          </button>
        ) : null}
      </div>
    </div>
  );
}