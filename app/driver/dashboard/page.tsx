"use client";

import { useEffect, useMemo, useState } from "react";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { cancellationPayoutLabel } from "@/lib/payouts/driverEarningsHistory";
import { formatUsdFromCents } from "@/lib/money";
import { cancellationEarningsCents, cancellationCompensationLabel as compensationStateLabel, type CancellationCompensationAmounts } from "@/lib/payouts/cancellationCompensation";



type DashboardRide = {
  id: string;
  departureTime: string;
  departureTimeMs?: number;
  status: string;

  distanceMiles: number;
  originCity: string;
  destinationCity: string;
  netAfterDisputeFeeCents: number | null;
  // These fields are already returned by dashboard-stats.
  bookingId?: string | null;
  paymentType?: string | null;
  originalPaymentType?: string | null;
  grossAmountCents?: number | null;
  platformFeeCents?: number | null;
  driverNetCents: number | null;
  driverDisputeFeeCents: number | null;
  accountingStatus: "AVAILABLE" | "UNAVAILABLE";
  payoutEligible: boolean | null;
  settlementLabel: string | null;
  exclusionReason: string | null;
  effectiveTime?: string;
  effectiveTimeMs?: number;
};

type CancelledDashboardRide = {
  id: string;
  originCity: string;
  destinationCity: string;
  departureTime: string;
  cancelledAt: string | null;
  cancelledBy: "RIDER" | "UNKNOWN";
  compensation?: CancellationCompensationAmounts | null;
  paymentType: string | null;
};

type DashboardStatsResponse =
  | { ok: true; rides: DashboardRide[]; cancelledRides: CancelledDashboardRide[] }
  | { ok: false; error: string };

type RangeKey =
  | "TODAY"
  | "YESTERDAY"
  | "THIS_WEEK"
  | "THIS_MONTH"
  | "THIS_YEAR"
  | "ALL"
  | "CUSTOM";

type NonCustomRange = Exclude<RangeKey, "CUSTOM">;

/* ---------- Date helpers ---------- */

function safeDate(value: unknown): Date | null {
  if (value == null) return null;

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }

  if (typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  if (typeof value === "string") {
    const s = value.trim();

    if (/^\d{10,17}$/.test(s)) {
      const num = Number(s);
      if (!Number.isFinite(num)) return null;
      const d = new Date(num);
      return Number.isNaN(d.getTime()) ? null : d;
    }

    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  return null;
}

function startOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function endOfDay(d: Date) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

function isSameDay(a: Date, b: Date) {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function startOfWeekMonday(now: Date) {
  const d = startOfDay(now);
  const day = d.getDay();
  const diffToMonday = (day + 6) % 7;
  d.setDate(d.getDate() - diffToMonday);
  return d;
}

function filterByPresetRange<T extends { dt: Date }>(
  rides: T[],
  range: NonCustomRange
) {
  const now = new Date();

  if (range === "ALL") return rides;

  if (range === "TODAY") {
    return rides.filter((r) => isSameDay(r.dt, now));
  }

  if (range === "YESTERDAY") {
    const y = new Date(now);
    y.setDate(y.getDate() - 1);
    return rides.filter((r) => isSameDay(r.dt, y));
  }

  if (range === "THIS_WEEK") {
    const start = startOfWeekMonday(now);
    const end = new Date(start);
    end.setDate(end.getDate() + 7);
    return rides.filter((r) => r.dt >= start && r.dt < end);
  }

  if (range === "THIS_MONTH") {
    const year = now.getFullYear();
    const month = now.getMonth();
    const start = new Date(year, month, 1, 0, 0, 0, 0);
    const end = new Date(year, month + 1, 1, 0, 0, 0, 0);
    return rides.filter((r) => r.dt >= start && r.dt < end);
  }

  if (range === "THIS_YEAR") {
    const year = now.getFullYear();
    const start = new Date(year, 0, 1, 0, 0, 0, 0);
    const end = new Date(year + 1, 0, 1, 0, 0, 0, 0);
    return rides.filter((r) => r.dt >= start && r.dt < end);
  }

  return rides;
}

function filterByCustomRange<T extends { dt: Date }>(
  rides: T[],
  startDateStr: string | null,
  endDateStr: string | null
) {
  if (!startDateStr || !endDateStr) return [];

  // Date inputs are local calendar dates, not UTC midnight timestamps.
  const startRaw = safeDate(`${startDateStr}T00:00:00`);
  const endRaw = safeDate(`${endDateStr}T00:00:00`);
  if (!startRaw || !endRaw) return [];

  const start = startOfDay(startRaw);
  const end = endOfDay(endRaw);

  if (start > end) return [];

  return rides.filter((r) => r.dt >= start && r.dt <= end);
}

function formatLocalDateTime(dt: Date): { datePart: string; timePart: string } {
  return {
    datePart: dt.toLocaleDateString(undefined, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }),
    timePart: dt.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    }),
  };
}

function getRideEarningsCents(ride: DashboardRide): number | null {
  const value = ride.netAfterDisputeFeeCents;
  return ride.accountingStatus === "AVAILABLE" && typeof value === "number" && Number.isSafeInteger(value)
    ? value : null;
}

/* ---------- CSV export ---------- */

type CsvCell = string | number | null | undefined;

function encodeDashboardCsvCell(value: CsvCell): string {
  if (value == null) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  // Protect spreadsheet users from formula injection in addresses and labels.
  // Actual numeric amounts (including negative earnings) remain numeric.
  const text = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

function buildDashboardCsv(rows: CsvCell[][]): string {
  return "\uFEFF" + rows.map((row) => row.map(encodeDashboardCsvCell).join(",")).join("\r\n") + "\r\n";
}

function csvLocalDateTime(value: unknown): string | null {
  const dt = safeDate(value);
  if (!dt) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

function csvUsd(cents: number | null | undefined): number | null {
  return typeof cents === "number" && Number.isSafeInteger(cents) ? cents / 100 : null;
}

function cancellationCompensationLabel(ride: CancelledDashboardRide): string {
  if (ride.compensation) {
    const c = ride.compensation;
    const label = compensationStateLabel(c.state);
    const settlement = c.payoutState === "PAID" ? "Transfer recorded" : c.payoutState === "RESERVED" ? "Reserved for payout" : c.payoutState === "REVIEW_REQUIRED" ? "Payout review required" : c.payoutState === "UNALLOCATED" ? "Not yet allocated" : null;
    return settlement ? `${label}; ${settlement}${c.payoutWeekKey ? ` (${c.payoutWeekKey})` : ""}` : label;
  }
  return "No cancellation fee record";
}

function completedDashboardCsvRows(items: { dt: Date; raw: DashboardRide }[], timeZone: string): CsvCell[][] {
  return [
    ["Ride ID", "Booking ID", "Status", "Scheduled time (local)",
      "Dashboard date (local; completion or scheduled fallback)", "Time zone", "Pickup", "Destination",
      "Distance (miles)", "Payment method", "Original payment method", "Gross amount (USD)",
      "Platform fee (USD)", "Dispute fee (USD)", "Net earnings (USD; may be pending)",
      "Accounting status", "Settlement status", "Payout eligible", "Payout exclusion reason"],
    ...items.map(({ dt, raw }): CsvCell[] => {
      const earnings = getRideEarningsCents(raw);
      const hasAccounting = earnings !== null;
      return [raw.id, raw.bookingId, raw.status, csvLocalDateTime(raw.departureTime),
        csvLocalDateTime(dt), timeZone, raw.originCity, raw.destinationCity,
        raw.distanceMiles ?? 0, raw.paymentType, raw.originalPaymentType,
        hasAccounting ? csvUsd(raw.grossAmountCents) : null,
        hasAccounting ? csvUsd(raw.platformFeeCents) : null,
        hasAccounting ? csvUsd(raw.driverDisputeFeeCents) : null,
        csvUsd(earnings), hasAccounting ? "AVAILABLE" : "REQUIRES_REVIEW",
        hasAccounting ? raw.settlementLabel : "Requires review",
        !hasAccounting || typeof raw.payoutEligible !== "boolean" ? "Unknown" : raw.payoutEligible ? "Yes" : "No",
        hasAccounting && raw.payoutEligible === false ? raw.exclusionReason : null];
    }),
  ];
}

function cancelledDashboardCsvRows(
  history: { dated: { dt: Date; raw: CancelledDashboardRide }[]; unknownDate: CancelledDashboardRide[] },
  timeZone: string
): CsvCell[][] {
  const items = [
    ...history.dated.map(({ dt, raw }) => ({ dt, raw })),
    ...history.unknownDate.map((raw) => ({ dt: null, raw })),
  ];
  return [
    ["Ride ID", "Status", "Scheduled time (local)", "Cancellation time (local)", "Time zone",
      "Pickup", "Destination", "Payment method", "Cancelled by", "Cancellation date status", "Cancellation earnings status", "Cancellation fee (USD)", "Processing cost (USD)", "Cancellation earnings (USD)"],
    ...items.map(({ dt, raw }): CsvCell[] => [raw.id, "CANCELLED", csvLocalDateTime(raw.departureTime),
      csvLocalDateTime(dt), timeZone, raw.originCity, raw.destinationCity, raw.paymentType,
      raw.cancelledBy, dt ? "Recorded" : "Not recorded", cancellationCompensationLabel(raw),
      csvUsd(raw.compensation?.feeAmountCents), csvUsd(raw.compensation?.processorFeeCents), csvUsd(raw.compensation?.netAmountCents)]),
  ];
}

function downloadDashboardCsv(rows: CsvCell[][], filename: string): void {
  if (rows.length <= 1) return;
  const url = URL.createObjectURL(new Blob([buildDashboardCsv(rows)], { type: "text/csv;charset=utf-8;" }));
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    // Keep the object URL alive until the browser has initiated the download.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/* ---------- Page ---------- */

const RANGE_OPTIONS: [RangeKey, string][] = [
  ["TODAY", "Today"],
  ["YESTERDAY", "Yesterday"],
  ["THIS_WEEK", "This week"],
  ["THIS_MONTH", "This month"],
  ["THIS_YEAR", "This year"],
  ["ALL", "All time"],
  ["CUSTOM", "Custom"],
];

type DashboardFilters = {
  range: RangeKey;
  customStart: string;
  customEnd: string;
  rideTab: "COMPLETED" | "CANCELLED";
};

const DEFAULT_DASHBOARD_FILTERS: DashboardFilters = {
  range: "TODAY",
  customStart: "",
  customEnd: "",
  rideTab: "COMPLETED",
};

function storedDateInput(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : "";
}

function readDashboardFilters(key: string): DashboardFilters {
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(key) ?? "null") as Partial<DashboardFilters> | null;
    if (!saved || typeof saved !== "object") return DEFAULT_DASHBOARD_FILTERS;
    return {
      range: RANGE_OPTIONS.some(([key]) => key === saved.range) ? saved.range! : "TODAY",
      customStart: storedDateInput(saved.customStart),
      customEnd: storedDateInput(saved.customEnd),
      rideTab: saved.rideTab === "CANCELLED" ? "CANCELLED" : "COMPLETED",
    };
  } catch {
    return DEFAULT_DASHBOARD_FILTERS;
  }
}

function writeDashboardFilters(key: string, filters: DashboardFilters): void {
  try {
    window.sessionStorage.setItem(key, JSON.stringify(filters));
  } catch {
    // Storage may be disabled. Filtering still works in the current page.
  }
}

function CancelledRideCard({ ride, date }: { ride: CancelledDashboardRide; date: Date | null }) {
  const c = ride.compensation;
  const scheduled = safeDate(ride.departureTime);
  return (
    <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4 shadow-sm">
      <p className="font-medium text-slate-900">{ride.originCity} {"\u2192"} {ride.destinationCity}</p>
      <p className="mt-1 text-xs text-slate-600">
        {date ? `Cancelled: ${date.toLocaleString()}` : "Cancellation date not recorded"}
      </p>
      {scheduled && <p className="text-xs text-slate-600">Scheduled: {scheduled.toLocaleString()}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium text-rose-800">{ride.cancelledBy === "RIDER" ? "Cancelled by rider" : "Cancelled (initiator not recorded)"}</span>
        <span className="rounded-full border border-slate-200 bg-white px-2 py-0.5 text-slate-700">{ride.paymentType ?? "Payment method unknown"}</span>
      </div>
      {c?.state === "CALCULATED" && c.processorFeeCents != null && c.netAmountCents != null ? (
        <dl className="mt-3 grid grid-cols-2 gap-3 rounded-xl bg-white p-3 text-xs text-slate-600 sm:grid-cols-4">
          <div>
            <dt>Cancellation fee</dt>
            <dd className="mt-1 text-sm tabular-nums text-slate-900">{formatUsdFromCents(c.feeAmountCents)}</dd>
          </div>
          <div>
            <dt>Processing cost</dt>
            <dd className="mt-1 text-sm tabular-nums text-slate-900">{formatUsdFromCents(c.processorFeeCents)}</dd>
          </div>
          <div>
            <dt>Driver earnings</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums text-emerald-800">{formatUsdFromCents(c.netAmountCents)}</dd>
          </div>
          <div>
            <dt>Weekly payout</dt>
            <dd className="mt-1 font-medium text-slate-900">
              {cancellationPayoutLabel(c)}
              {c.payoutWeekKey && <span className="block">{c.payoutWeekKey}</span>}
            </dd>
          </div>
        </dl>
      ) : (
        <p className="mt-2 text-xs text-slate-600">{cancellationCompensationLabel(ride)}</p>
      )}
    </div>
  );
}

export default function DriverDashboardPage() {
  const { data: session, status } = useSession();
  const router = useRouter();

  const [rides, setRides] = useState<DashboardRide[]>([]);
  const [cancelledRides, setCancelledRides] = useState<CancelledDashboardRide[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedForUserId, setLoadedForUserId] = useState<string | null>(null);

  const userId = (session?.user as { id?: string } | undefined)?.id;
  const storageKey = status === "authenticated" && userId
    ? `hdriven:driver-dashboard:filters:v1:${userId}` : null;
  const [storedView, setStoredView] = useState<{ key: string | null; filters: DashboardFilters } | null>(null);
  const viewReady = storedView !== null && storedView.key === storageKey;
  const filters = viewReady && storedView ? storedView.filters : DEFAULT_DASHBOARD_FILTERS;
  const { range, customStart, customEnd, rideTab } = filters;

  // Restore only after the authenticated account is known; never write the
  // default filter over saved preferences during the first render.
  useEffect(() => {
    if (status === "loading") return;
    setStoredView({ key: storageKey, filters: storageKey ? readDashboardFilters(storageKey) : DEFAULT_DASHBOARD_FILTERS });
  }, [status, storageKey]);

  function updateFilters(change: Partial<DashboardFilters>) {
    const next = { ...filters, ...change };
    setStoredView({ key: storageKey, filters: next });
    // Persist on user interaction, before navigating away from the dashboard.
    if (storageKey) writeDashboardFilters(storageKey, next);
  }

  useEffect(() => {
    if (status === "loading") return;

    if (!session) {
      router.replace("/auth/login?callbackUrl=/driver/dashboard");
      return;
    }

    const role = (session.user as { role?: string } | undefined)?.role;

    if (role !== "DRIVER" && role !== "ADMIN") {
      router.replace("/");
      return;
    }

    (async () => {
      try {
        setLoading(true);
        setError(null);

        const res = await fetch("/api/driver/dashboard-stats", {  cache: "no-store",});
        const data: DashboardStatsResponse = await res.json();

        if (!res.ok || !("ok" in data) || !data.ok) {
          throw new Error(
            (data as { error?: string } | undefined)?.error ||
              "Failed to load stats."
          );
        }

        setRides(data.rides ?? []);
        setCancelledRides(data.cancelledRides ?? []);
        setLoadedForUserId(userId ?? null);
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Could not load dashboard.");
      } finally {
        setLoading(false);
      }
    })();
  }, [session, status, router, userId]);

  const normalizedCompleted = useMemo(() => {
    const completed = rides.filter(
      (r) => String(r.status || "").toUpperCase() === "COMPLETED"
    );

    const withDates = completed
      .map((raw, index) => {
        const dt =
          safeDate(raw.effectiveTimeMs) ??
          safeDate(raw.effectiveTime) ??
          safeDate(raw.departureTimeMs) ??
          safeDate(raw.departureTime) ??
          null;

        if (!dt) return null;

        const uniqueKey = [
          raw.id,
          raw.departureTimeMs ?? raw.departureTime ?? "no-time",
          index,
        ].join("::");

        return { dt, raw, uniqueKey };
      })
      .filter(Boolean) as { dt: Date; raw: DashboardRide; uniqueKey: string }[];

    withDates.sort((a, b) => b.dt.getTime() - a.dt.getTime());
    return withDates;
  }, [rides]);

  const filtered = useMemo(() => {
    if (range === "CUSTOM") {
      return filterByCustomRange(
        normalizedCompleted.map(({ dt, raw }) => ({ dt, raw })),
        customStart || null,
        customEnd || null
      ).map((item) => {
        const match = normalizedCompleted.find(
          (r) =>
            r.raw === item.raw &&
            r.dt.getTime() === item.dt.getTime()
        );
        return match!;
      });
    }

    return filterByPresetRange(
      normalizedCompleted.map(({ dt, raw }) => ({ dt, raw })),
      range as NonCustomRange
    ).map((item) => {
      const match = normalizedCompleted.find(
        (r) =>
          r.raw === item.raw &&
          r.dt.getTime() === item.dt.getTime()
      );
      return match!;
    });
  }, [normalizedCompleted, range, customStart, customEnd]);

  const cancellationHistory = useMemo(() => {
    const dated = cancelledRides.flatMap((raw) => {
      const dt = safeDate(raw.cancelledAt);
      return dt ? [{ dt, raw }] : [];
    });
    dated.sort((a, b) => b.dt.getTime() - a.dt.getTime());
    const unknownDate = cancelledRides
      .filter((raw) => !safeDate(raw.cancelledAt))
      .sort((a, b) => (safeDate(b.departureTime)?.getTime() ?? 0) -
        (safeDate(a.departureTime)?.getTime() ?? 0));
    const filteredDated = range === "CUSTOM"
      ? filterByCustomRange(dated, customStart || null, customEnd || null)
      : filterByPresetRange(dated, range);
    return {
      dated: filteredDated,
      unknownDate: range === "ALL" ? unknownDate : [],
      unknownDateCount: unknownDate.length,
    };
  }, [cancelledRides, range, customStart, customEnd]);

  const calculatedCancellationCents = cancellationEarningsCents(
    [...cancellationHistory.dated.map(item => item.raw), ...cancellationHistory.unknownDate]
      .map(ride => ride.compensation)
  );

  const totals = useMemo(() => {
    const ridesCount = filtered.length;
    const totalMiles = filtered.reduce(
      (sum, r) => sum + (r.raw.distanceMiles ?? 0),
      0
    );
    const missingAccountingCount = filtered.filter((r) => getRideEarningsCents(r.raw) === null).length;
    const totalEarningsCents = filtered.reduce(
      (sum, r) => sum + (getRideEarningsCents(r.raw) ?? 0), 0
    );
    const disputeFeeCents = filtered.reduce(
      (sum, r) => sum + (getRideEarningsCents(r.raw) === null ? 0 : r.raw.driverDisputeFeeCents ?? 0), 0
    );
    const avgPerRideCents = missingAccountingCount > 0 ? null : ridesCount
      ? Math.round(totalEarningsCents / ridesCount) : 0;

    return { ridesCount, totalMiles, totalEarningsCents, avgPerRideCents, missingAccountingCount, disputeFeeCents };
  }, [filtered]);

  const isCustomActive = range === "CUSTOM";
  const customHasBothDates = !!customStart && !!customEnd;
  const exportCount = rideTab === "COMPLETED"
    ? filtered.length : cancellationHistory.dated.length + cancellationHistory.unknownDate.length;
  const canExport = status === "authenticated" && !!userId && loadedForUserId === userId &&
    !loading && !error && exportCount > 0;

  function handleExportCsv() {
    if (!canExport) return;
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const rows = rideTab === "COMPLETED"
      ? completedDashboardCsvRows(filtered, timeZone)
      : cancelledDashboardCsvRows(cancellationHistory, timeZone);
    const scope = range === "CUSTOM"
      ? `${customStart}-to-${customEnd}`
      : range.toLowerCase().replace(/_/g, "-");
    downloadDashboardCsv(rows, `hdriven-driver-${rideTab.toLowerCase()}-rides-${scope}.csv`);
  }

  if (status === "loading" || !viewReady) {
    return <p className="py-10 text-center text-slate-600">Loading…</p>;
  }

  return (
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50">
      <div className="mx-auto max-w-5xl space-y-8 px-4 py-10">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-slate-900">
              Driver dashboard
            </h1>
            <p className="text-sm text-slate-600">
              Track completed rides, cancellations, distance, and earnings over time.
            </p>
          </div>

          <div className="inline-flex flex-wrap gap-2 rounded-full border border-slate-200 bg-white p-1 shadow-sm">
            {RANGE_OPTIONS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => updateFilters({ range: key })}
                className={`rounded-full px-3 py-1 text-xs font-medium ${
                  range === key
                    ? "bg-slate-900 text-white"
                    : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </header>

        {isCustomActive && (
          <section className="space-y-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Custom date range
            </p>

            <div className="flex flex-wrap items-center gap-3 text-sm">
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-600">From</span>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => updateFilters({ customStart: e.target.value })}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-600">To</span>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => updateFilters({ customEnd: e.target.value })}
                  className="rounded-lg border border-slate-300 px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            </div>

            {!customHasBothDates && (
              <p className="text-[11px] text-slate-500">
                Select both start and end date to apply the custom range.
              </p>
            )}
          </section>
        )}

        {loading ? (
          <p className="text-sm text-slate-500">Loading stats…</p>
        ) : error ? (
          <p className="text-sm text-rose-600">{error}</p>
        ) : null}

        {!loading && !error && (
          <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {totals.missingAccountingCount > 0 ? "Known earnings subtotal" : "Total earnings"}
              </p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                {formatUsdFromCents(totals.totalEarningsCents + calculatedCancellationCents)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                After HDRIVEN usage fees and recorded processing deductions. Includes earnings awaiting confirmation.
                <span className="block mt-1">Ride earnings: {formatUsdFromCents(totals.totalEarningsCents)}</span>
                <span className="block">Cancellation earnings: {formatUsdFromCents(calculatedCancellationCents)}</span>
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Completed rides
              </p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                {totals.ridesCount}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Status: COMPLETED only
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Total miles
              </p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                {totals.totalMiles.toFixed(1)}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Based on stored distanceMiles
              </p>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
                Cancelled rides
              </p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                {cancellationHistory.dated.length + cancellationHistory.unknownDate.length}
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Assigned rides cancelled before meter start
              </p>
            </div>
          </section>
        )}

        {!loading && !error && totals.missingAccountingCount > 0 && (
          <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            {totals.missingAccountingCount} completed ride(s) lack a unique accounting ledger entry. The earnings subtotal is incomplete; no estimated fare was substituted.
          </p>
        )}
        {!loading && !error && totals.disputeFeeCents > 0 && (
          <p className="text-xs text-slate-600">Dispute fee adjustments included: -{formatUsdFromCents(totals.disputeFeeCents)}. Adjustments follow the original ride date.</p>
        )}

        {!loading && !error && (
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2" role="group" aria-label="Ride history">
            <button type="button" aria-pressed={rideTab === "COMPLETED"}
              onClick={() => updateFilters({ rideTab: "COMPLETED" })}
              className={`rounded-full px-4 py-2 text-sm font-medium ${rideTab === "COMPLETED" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-white"}`}>
              Completed rides ({totals.ridesCount})
            </button>
            <button type="button" aria-pressed={rideTab === "CANCELLED"}
              onClick={() => updateFilters({ rideTab: "CANCELLED" })}
              className={`rounded-full px-4 py-2 text-sm font-medium ${rideTab === "CANCELLED" ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-white"}`}>
              Cancelled rides ({cancellationHistory.dated.length + cancellationHistory.unknownDate.length})
            </button>
            <button type="button" onClick={handleExportCsv} disabled={!canExport}
              title={`Export ${exportCount} rides in the selected tab and date range`}
              className="ml-auto rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50">
              Export CSV
            </button>
          </div>
        )}

        {!loading && !error && rideTab === "CANCELLED" && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-800">Cancelled rides in selected period</h2>
            <p className="text-xs text-slate-600">
              Assigned rides cancelled before meter start. Date filters use the recorded cancellation event.
              These rides do not count as completed rides or miles. Confirmed cancellation earnings are included in total earnings and the normal weekly payout.
            </p>
            {range !== "ALL" && cancellationHistory.unknownDateCount > 0 && (
              <p className="text-xs text-slate-600">
                {cancellationHistory.unknownDateCount} older cancellation(s) have no confirmed cancellation date. Select All time to see them.
              </p>
            )}
            {cancellationHistory.dated.length === 0 && cancellationHistory.unknownDate.length === 0 && (
              <p className="text-sm text-slate-500">No cancelled rides found for this range.</p>
            )}
            {cancellationHistory.dated.map(({ raw, dt }) => (
              <CancelledRideCard key={raw.id} ride={raw} date={dt} />
            ))}
            {cancellationHistory.unknownDate.length > 0 && (
              <>
                <h3 className="pt-2 text-sm font-semibold text-slate-700">Older records without a confirmed cancellation date</h3>
                {cancellationHistory.unknownDate.map((raw) => (
                  <CancelledRideCard key={raw.id} ride={raw} date={null} />
                ))}
              </>
            )}
          </section>
        )}

        {!loading && !error && rideTab === "COMPLETED" && (
          <section className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-800">
              Completed rides in selected period
            </h2>
            <p className="text-xs text-slate-600">Uses trip completion date, or scheduled date if no completion timestamp is stored. Earnings are not a bank payout quote.</p>

            {filtered.length === 0 ? (
              <p className="text-sm text-slate-500">
                {range === "CUSTOM" && customHasBothDates
                  ? "No completed rides found in this custom range."
                  : "No completed rides found for this range."}
              </p>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
                <div className="max-h-[420px] overflow-auto">
                  <table className="min-w-full text-sm">
                    <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                      <tr>
                        <th className="px-4 py-2 text-left">Date</th>
                        <th className="px-4 py-2 text-left">Route</th>
                        <th className="px-4 py-2 text-right">Miles</th>
                        <th className="px-4 py-2 text-right">Earnings</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map(({ dt, raw, uniqueKey }) => {
                        const { datePart, timePart } = formatLocalDateTime(dt);
                        const earningsCents = getRideEarningsCents(raw);

                        return (
                          <tr
                            key={uniqueKey}
                            className="cursor-pointer border-t border-slate-100 hover:bg-slate-50/60"
                            onClick={() => router.push(`/driver/rides/${raw.id}`)}
                          >
                            <td className="px-4 py-2 align-middle text-slate-700">
                              {datePart}{" "}
                              {timePart && (
                                <span className="text-[11px] text-slate-400">
                                  {timePart}
                                </span>
                              )}
                            </td>
                            <td className="px-4 py-2 align-middle text-slate-700">
                              {raw.originCity} → {raw.destinationCity}
                            </td>
                            <td className="px-4 py-2 text-right align-middle text-slate-700">
                              {(raw.distanceMiles ?? 0).toFixed(1)}
                            </td>
                            <td className="px-4 py-2 text-right align-middle text-slate-900">
                              {earningsCents === null ? (
                                <span className="text-amber-800">Requires review</span>
                              ) : (
                                <>
                                  {formatUsdFromCents(earningsCents)}
                                  {(raw.driverDisputeFeeCents ?? 0) > 0 && (
                                    <div className="text-[11px] text-rose-700">Includes -{formatUsdFromCents(raw.driverDisputeFeeCents ?? 0)} dispute fee</div>
                                  )}
                                  {raw.settlementLabel && <div className="text-[11px] text-slate-500">{raw.settlementLabel}</div>}
                                  {raw.payoutEligible === false && raw.exclusionReason && (
                                    <div className="text-[11px] text-slate-500">{raw.exclusionReason}</div>
                                  )}
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="border-t border-slate-100 px-4 py-2 text-[11px] text-slate-500">
                  Click a row to open full ride details.
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}