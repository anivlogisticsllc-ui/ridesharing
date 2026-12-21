// app/rider/portal/page.tsx

"use client";
import FareBalances from "../../FareBalances";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { RiderTripMeter } from "@/components/rider/RiderTripMeter";
import { RideCancellationDialog, canCancelRiderRide } from "@/components/rider/RideCancellationDialog";
import type { RiderCancellationConfirmation } from "@/lib/rides/riderCancellationQuote";

type BookingStatus = "PENDING" | "CONFIRMED" | "ACCEPTED" | "COMPLETED" | "CANCELLED" | "EXPIRED";
type PaymentType = "CARD" | "CASH";
type RiderMeterStatus = "OPEN" | "FULL" | "IN_ROUTE" | "COMPLETED";
type TipPercent = 10 | 15 | 20;

const POST_TRIP_REVIEW_WINDOW_MS = 10 * 60 * 1000;

type Booking = {
  id: string;
  bookingId: string | null;

  status: BookingStatus;
  rideId: string;
  originCity: string;
  destinationCity: string;
  departureTime: string;
  cancelledAt?: string | null;
  rideStatus: string;
  driverName: string | null;
  driverPublicId: string | null;
  conversationId: string | null;
  isRideOnly?: boolean;

  distanceMiles?: number | null;
  passengerCount?: number | null;
  tripStartedAt?: string | null;
  tripCompletedAt?: string | null;

  paymentType?: PaymentType | null;
  cashDiscountBps?: number | null;

  baseTotalPriceCents?: number | null;
  effectiveTotalPriceCents?: number | null;
  totalPriceCents?: number | null;

  tipEligibleUntil?: string | null;
  tipStatus?: "ELIGIBLE" | "SUCCEEDED" | "SKIPPED" | "FAILED" | "NOT_OFFERED" | null;
  tipAmountCents?: number | null;
  tipPercent?: number | null;
  tipChargedAt?: string | null;
  tipSkippedAt?: string | null;

  originalPaymentType?: PaymentType | null;
  originalCashDiscountBps?: number | null;
  cashNotPaidAt?: string | null;
  cashDiscountRevokedAt?: string | null;
  cashDiscountRevokedReason?: string | null;
  fallbackCardChargedAt?: string | null;

  refundIssued?: boolean | null;
  refundAmountCents?: number | null;
  refundIssuedAt?: string | null;
  disputeResolvedAt?: string | null;
};

type ApiResponse = { ok: true; bookings: Booking[] } | { ok: false; error: string };

type ConversationNotification = {
  conversationId: string;
  latestMessageId: string | null;
  latestMessageCreatedAt: string | null;
  latestMessageSenderId: string | null;
  senderType: "RIDER" | "DRIVER" | "UNKNOWN";
};

type RideTab = "UPCOMING" | "COMPLETED" | "CANCELLED";
type RideDateFilter = "LAST_7" | "LAST_30" | "NEXT_7" | "NEXT_30" | "ALL" | "CUSTOM";
type RideFilters = {
  date: RideDateFilter;
  search: string;
  method: "ALL" | "CARD" | "CASH" | "UNKNOWN";
  from: string;
  to: string;
  draftFrom: string;
  draftTo: string;
};

function defaultRideFilters(tab: RideTab): RideFilters {
  return { date: tab === "COMPLETED" ? "LAST_30" : "ALL", search: "", method: "ALL",
    from: "", to: "", draftFrom: "", draftTo: "" };
}

/* ---------- helpers ---------- */

function safeDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function formatMoney(cents: number) {
  return (cents / 100).toFixed(2);
}

function normalizeCents(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

function isChatReadOnly(b: Booking): boolean {
  const completed = b.status === "COMPLETED" || b.rideStatus === "COMPLETED";
  const cancelledLike = b.status === "CANCELLED" || b.status === "EXPIRED";
  return completed || cancelledLike;
}

function getBaseFareCents(b: Booking): number | null {
  if (typeof b.baseTotalPriceCents === "number") return b.baseTotalPriceCents;
  if (typeof b.totalPriceCents === "number") return b.totalPriceCents;
  if (typeof b.effectiveTotalPriceCents === "number") return b.effectiveTotalPriceCents;
  return null;
}

function getEffectiveFareCents(b: Booking): number | null {
  if (typeof b.effectiveTotalPriceCents === "number") return b.effectiveTotalPriceCents;
  if (typeof b.totalPriceCents === "number") return b.totalPriceCents;
  if (typeof b.baseTotalPriceCents === "number") return b.baseTotalPriceCents;
  return null;
}

function getFallbackRefundState(b: Booking) {
  const originalPaymentType = b.originalPaymentType ?? null;
  const originallyCash = originalPaymentType === "CASH";

  const fallbackCharged = Boolean(
    originallyCash &&
      b.paymentType === "CARD" &&
      b.cashNotPaidAt &&
      b.fallbackCardChargedAt
  );

  const refundAmountCents = normalizeCents(b.refundAmountCents);
  const refundedAfterDispute = Boolean(b.refundIssued && refundAmountCents > 0);

  const preservedCashAccounting = fallbackCharged && refundedAfterDispute;

  return {
    fallbackCharged,
    refundedAfterDispute,
    preservedCashAccounting,
    refundAmountCents,
  };
}

function getDisplayFareCents(b: Booking): number | null {
  const { preservedCashAccounting } = getFallbackRefundState(b);
  const base = getBaseFareCents(b);
  const effective = getEffectiveFareCents(b);

  if (preservedCashAccounting) {
    return base;
  }

  return effective ?? base;
}

function getStoredTipCents(b: Booking): number {
  const tipStatus = String(b.tipStatus ?? "").toUpperCase();
  const tipAmountCents = normalizeCents(b.tipAmountCents);

  if (tipAmountCents <= 0) return 0;

  if (tipStatus === "SUCCEEDED" || tipStatus === "PENDING") {
    return tipAmountCents;
  }

  return 0;
}

function getFinalTotalLabel(b: Booking): string {
  const paymentLabel = getDisplayPaymentLabel(b);

  if (paymentLabel.startsWith("CASH")) return "Total due";
  if (paymentLabel === "CARD" || paymentLabel === "CARD fallback") return "Total charged";

  return "Total";
}

function getDisplayPaymentLabel(b: Booking): string {
  const { fallbackCharged, preservedCashAccounting } = getFallbackRefundState(b);

  if (preservedCashAccounting) return "CASH preserved";
  if (fallbackCharged) return "CARD fallback";

  if (b.paymentType === "CASH") return "CASH";
  if (b.paymentType === "CARD") return "CARD";
  return "n/a";
}

function matchesRideFilters(b: Booking, tab: RideTab, filters: RideFilters, now: Date): boolean {
  const search = filters.search.trim().toLowerCase();
  if (search && !`${b.originCity} ${b.destinationCity}`.toLowerCase().includes(search)) return false;

  const label = getDisplayPaymentLabel(b);
  const method = label.startsWith("CASH") ? "CASH" : label.startsWith("CARD") ? "CARD" : "UNKNOWN";
  if (filters.method !== "ALL" && filters.method !== method) return false;
  if (filters.date === "ALL") return true;

  const date = tab === "CANCELLED"
    ? safeDate(b.cancelledAt)
    : (tab === "COMPLETED" ? safeDate(b.tripCompletedAt) : null) ?? safeDate(b.departureTime);
  if (!date) return false;
  if (filters.date === "CUSTOM") {
    // Date inputs represent local calendar dates, not UTC midnight.
    const from = filters.from ? safeDate(`${filters.from}T00:00:00`) : null;
    const to = filters.to ? safeDate(`${filters.to}T23:59:59.999`) : null;
    return (!from || date >= from) && (!to || date <= to);
  }

  const boundary = new Date(now);
  const days = filters.date.endsWith("7") ? 7 : 30;
  if (filters.date.startsWith("NEXT_")) {
    boundary.setDate(boundary.getDate() + days);
    return date >= now && date <= boundary;
  }
  if (tab === "COMPLETED") {
    boundary.setHours(0, 0, 0, 0);
    boundary.setDate(boundary.getDate() - days + 1);
  } else boundary.setDate(boundary.getDate() - days);
  return date >= boundary && date <= now;
}

function getPaymentBadgeStyle(label: string) {
  const isCashLike = label.startsWith("CASH");
  return {
    border: "1px solid " + (isCashLike ? "#bbf7d0" : "#d1d5db"),
    background: isCashLike ? "#ecfdf5" : "#f9fafb",
    color: isCashLike ? "#166534" : "#111827",
  };
}

function formatDateTime(value: string | null | undefined): string | null {
  const d = safeDate(value);
  return d ? d.toLocaleString() : null;
}

function toRiderMeterStatus(rideStatus: string): RiderMeterStatus {
  if (rideStatus === "IN_ROUTE") return "IN_ROUTE";
  if (rideStatus === "COMPLETED") return "COMPLETED";
  return "OPEN";
}

function getTipAmountCents(baseFareCents: number, percent: TipPercent | null) {
  if (!percent) return 0;
  return Math.round((baseFareCents * percent) / 100);
}

function isWithinPostTripReviewWindow(booking: Booking) {
  if (booking.rideStatus !== "COMPLETED" && booking.status !== "COMPLETED") {
    return false;
  }

  if (booking.paymentType !== "CARD") {
    return false;
  }

  if (booking.tipStatus !== "ELIGIBLE") {
    return false;
  }

  if (booking.tipEligibleUntil) return Date.now() < Date.parse(booking.tipEligibleUntil);
  const completedAt = safeDate(booking.tripCompletedAt);
  if (!completedAt) {
    return false;
  }

  return Date.now() - completedAt.getTime() <= POST_TRIP_REVIEW_WINDOW_MS;
}

function dedupeByRideId(list: Booking[]): Booking[] {
  const map = new Map<string, Booking>();

  for (const b of list) {
    const existing = map.get(b.rideId);
    if (!existing) {
      map.set(b.rideId, b);
      continue;
    }

    const aHasBooking = !!existing.bookingId;
    const bHasBooking = !!b.bookingId;

    if (bHasBooking && !aHasBooking) {
      map.set(b.rideId, b);
      continue;
    }
    if (aHasBooking && !bHasBooking) continue;

    const score = (x: Booking) => {
      if (x.status === "COMPLETED" || x.rideStatus === "COMPLETED") return 30;
      if (x.rideStatus === "IN_ROUTE") return 20;
      if (x.rideStatus === "ACCEPTED" || x.status === "CONFIRMED") return 10;
      return 0;
    };

    if (score(b) > score(existing)) map.set(b.rideId, b);
  }

  return Array.from(map.values());
}

function PaymentBadge(props: { booking: Booking }) {
  const { booking } = props;
  const label = getDisplayPaymentLabel(booking);
  if (label === "n/a") return null;

  const style = getPaymentBadgeStyle(label);
  const isTrueCashDiscount =
    booking.paymentType === "CASH" &&
    (booking.cashDiscountBps ?? 0) > 0 &&
    !getFallbackRefundState(booking).preservedCashAccounting;

  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 8px",
        borderRadius: 999,
        fontSize: 11,
        fontWeight: 650,
        marginTop: 6,
        ...style,
      }}
      title={label}
    >
      {label}
      {isTrueCashDiscount ? (
        <span style={{ fontWeight: 600, color: "#166534" }}>
          {Math.round((booking.cashDiscountBps ?? 0) / 100)}% off
        </span>
      ) : null}
    </span>
  );
}

export default function RiderPortalPage() {
  const [fareBlocked,setFareBlocked] = useState(false);
  const router = useRouter();

  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [actionBusyId, setActionBusyId] = useState<string | null>(null);
  const [cancelTargetId, setCancelTargetId] = useState<string | null>(null);
  const cancelTarget = cancelTargetId === null ? null : bookings.find((b) =>
    (b.isRideOnly || !b.bookingId ? b.id : b.bookingId) === cancelTargetId
  ) ?? null;

  useEffect(() => {
    if (cancelTargetId !== null && (!cancelTarget || !canCancelRiderRide(cancelTarget))) {
      setCancelTargetId(null);
    }
  }, [cancelTargetId, cancelTarget]);
  const [receiptBusyId, setReceiptBusyId] = useState<string | null>(null);

  const [expandedBookingId, setExpandedBookingId] = useState<string | null>(null);

  const [activeChat, setActiveChat] = useState<{ conversationId: string; readOnly: boolean } | null>(null);

  const [chatNotifications, setChatNotifications] = useState<Record<string, number>>({});
  const [lastSeenMessageId, setLastSeenMessageId] = useState<Record<string, string | null>>({});

  const [requestCompleteBusyRideId, setRequestCompleteBusyRideId] = useState<string | null>(null);
  const [requestCompleteSentByRideId, setRequestCompleteSentByRideId] = useState<Record<string, boolean>>({});

  const [selectedTipPercentByRideId, setSelectedTipPercentByRideId] = useState<Record<string, TipPercent | null>>({});
  const [dismissedTipReviewByRideId, setDismissedTipReviewByRideId] = useState<Record<string, boolean>>({});
  const [tipBusyRideId, setTipBusyRideId] = useState<string | null>(null);

  const [liveRideBannerMessage, setLiveRideBannerMessage] = useState<string | null>(null);

  const lastSeenRef = useRef<Record<string, string | null>>({});
  const activeChatRef = useRef<{ conversationId: string; readOnly: boolean } | null>(null);
  const bookingsIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const chatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const activeRideSectionRef = useRef<HTMLDivElement | null>(null);
  const previousActiveRideIdsRef = useRef<string[]>([]);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastVariant, setToastVariant] = useState<"success" | "error">("success");

  const [activeTab, setActiveTab] = useState<RideTab>("UPCOMING");
  const [rideFilters, setRideFilters] = useState<Record<RideTab, RideFilters>>(() => ({
    UPCOMING: defaultRideFilters("UPCOMING"),
    COMPLETED: defaultRideFilters("COMPLETED"),
    CANCELLED: defaultRideFilters("CANCELLED"),
  }));

  function updateRideFilters(tab: RideTab, changes: Partial<RideFilters>) {
    setRideFilters((prev) => ({ ...prev, [tab]: { ...prev[tab], ...changes } }));
  }

  useEffect(() => {
    activeChatRef.current = activeChat;
  }, [activeChat]);

  useEffect(() => {
    lastSeenRef.current = lastSeenMessageId;
  }, [lastSeenMessageId]);

  async function refreshBookings(opts?: { silent?: boolean }) {
    const silent = opts?.silent ?? false;

    try {
      if (!silent) {
        setLoading(true);
        setError(null);
      }

      const res = await fetch("/api/rider/bookings", { method: "GET" });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        if (!silent) {
          setError(`Failed to load bookings. Status ${res.status}: ${text || "Unknown error"}`);
        }
        return;
      }

      const data: ApiResponse = await res.json();
      if (!data.ok) {
        if (!silent) setError(data.error || "Failed to load bookings");
        return;
      }

      setBookings(dedupeByRideId(data.bookings));
    } catch (err) {
      console.error("Error fetching rider bookings:", err);
      if (!silent) setError("Unexpected error while loading bookings");
    } finally {
      if (!silent) setLoading(false);
    }
  }


  useEffect(() => {
    let cancelled = false;

    (async () => {
      if (cancelled) return;
      await refreshBookings({ silent: false });
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const hasPotentialLiveRide = useMemo(() => {
    return bookings.some(
      (b) =>
        b.rideStatus === "IN_ROUTE" ||
        b.rideStatus === "ACCEPTED" ||
        (b.status === "CONFIRMED" &&
          b.rideStatus !== "COMPLETED" &&
          b.rideStatus !== "CANCELLED")
    );
  }, [bookings]);

  useEffect(() => {
    const intervalMs = hasPotentialLiveRide ? 15000 : 45000;

    const tick = async () => {
      await refreshBookings({ silent: true });
    };

    bookingsIntervalRef.current = setInterval(() => {
      void tick();
    }, intervalMs);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        void tick();
      }
    };

    const handleFocus = () => {
      void tick();
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("focus", handleFocus);

    return () => {
      if (bookingsIntervalRef.current) clearInterval(bookingsIntervalRef.current);
      bookingsIntervalRef.current = null;

      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("focus", handleFocus);
    };
  }, [hasPotentialLiveRide]);

  useEffect(() => {
    let cancelled = false;

    async function pollChat() {
      try {
        const res = await fetch("/api/rider/chat-notifications", { method: "GET" });
        if (!res.ok) return;

        const data = (await res.json()) as
          | { ok: true; notifications: ConversationNotification[] }
          | { ok: false; error: string };

        if (cancelled || !data.ok) return;

        const notifications = data.notifications || [];
        const activeConvId = activeChatRef.current?.conversationId ?? null;
        const seenMap = lastSeenRef.current || {};

        setChatNotifications((prev) => {
          let changed = false;
          const next = { ...prev };

          for (const n of notifications) {
            const convId = n.conversationId;
            const latestId = n.latestMessageId ?? null;

            if (activeConvId && convId === activeConvId) {
              if ((next[convId] ?? 0) !== 0) {
                next[convId] = 0;
                changed = true;
              }
              continue;
            }

            if (!latestId) {
              if ((next[convId] ?? 0) !== 0) {
                next[convId] = 0;
                changed = true;
              }
              continue;
            }

            const lastSeenId = seenMap[convId] ?? null;
            const shouldBeUnread = n.senderType === "DRIVER" && latestId !== lastSeenId;

            if (shouldBeUnread) {
              if ((next[convId] ?? 0) !== 1) {
                next[convId] = 1;
                changed = true;
              }
            } else {
              if ((next[convId] ?? 0) === 1) {
                // keep as-is
              } else if ((next[convId] ?? 0) !== 0) {
                next[convId] = 0;
                changed = true;
              }
            }
          }

          return changed ? next : prev;
        });

        if (activeConvId) {
          const active = notifications.find((n) => n.conversationId === activeConvId);
          const latestId = active?.latestMessageId ?? null;

          if (latestId && (seenMap[activeConvId] ?? null) !== latestId) {
            const nextSeen = { ...seenMap, [activeConvId]: latestId };
            lastSeenRef.current = nextSeen;
            setLastSeenMessageId(nextSeen);
          }
        }
      } catch (err) {
        console.error("Error polling chat notifications:", err);
      }
    }

    void pollChat();
    chatIntervalRef.current = setInterval(pollChat, 8000);

    return () => {
      cancelled = true;
      if (chatIntervalRef.current) clearInterval(chatIntervalRef.current);
      chatIntervalRef.current = null;
    };
  }, []);

  function openChat(conversationId: string, readOnly: boolean) {
    setActiveChat({ conversationId, readOnly });
    setChatNotifications((prev) => ({ ...prev, [conversationId]: 0 }));
  }

  const isCompletedBooking = (b: Booking) => b.status === "COMPLETED" || b.rideStatus === "COMPLETED";
  const isCancelledRide = (b: Booking) => b.status === "CANCELLED" || b.rideStatus === "CANCELLED";
  const isCancelledLike = (b: Booking) => isCancelledRide(b) || b.status === "EXPIRED";

  const { activeRides, upcoming, completed, cancelled } = useMemo(() => {
    const active = bookings.filter((b) => b.rideStatus === "IN_ROUTE");

    const upcomingRaw = bookings.filter(
      (b) => !isCompletedBooking(b) && !isCancelledLike(b) && b.rideStatus !== "IN_ROUTE"
    );

    const completedRaw = bookings.filter(isCompletedBooking);

    active.sort((a, b) => (safeDate(a.departureTime)?.getTime() ?? 0) - (safeDate(b.departureTime)?.getTime() ?? 0));
    upcomingRaw.sort((a, b) => (safeDate(a.departureTime)?.getTime() ?? 0) - (safeDate(b.departureTime)?.getTime() ?? 0));
    completedRaw.sort((a, b) => {
      const da = safeDate(a.tripCompletedAt || a.departureTime)?.getTime() ?? 0;
      const db = safeDate(b.tripCompletedAt || b.departureTime)?.getTime() ?? 0;
      return db - da;
    });

    const cancelledRaw = bookings.filter(
      (b) => isCancelledRide(b) && !isCompletedBooking(b) && b.rideStatus !== "IN_ROUTE"
    );
    cancelledRaw.sort((a, b) => {
      const da = safeDate(a.cancelledAt)?.getTime() ?? -Infinity;
      const db = safeDate(b.cancelledAt)?.getTime() ?? -Infinity;
      if (da !== db) return db - da;
      // Scheduled time is only a tie-breaker, never a cancellation timestamp.
      return (safeDate(b.departureTime)?.getTime() ?? 0) -
        (safeDate(a.departureTime)?.getTime() ?? 0) || a.id.localeCompare(b.id);
    });

    return { activeRides: active, upcoming: upcomingRaw, completed: completedRaw, cancelled: cancelledRaw };
  }, [bookings]);

  useEffect(() => {
    const currentActiveIds = activeRides.map((r) => r.rideId).sort();
    const previousActiveIds = previousActiveRideIdsRef.current;
    const hadNoActiveRide = previousActiveIds.length === 0;
    const hasActiveRideNow = currentActiveIds.length > 0;

    if (hadNoActiveRide && hasActiveRideNow) {
      setActiveTab("UPCOMING");
      setLiveRideBannerMessage("Your trip is now live. Meter started.");
      setTimeout(() => {
        activeRideSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }, 120);
    }

    previousActiveRideIdsRef.current = currentActiveIds;
  }, [activeRides]);



  const [deadlineTick, setDeadlineTick] = useState(0);
  useEffect(() => {
    const now = Date.now();
    const next = completed.filter(b => b.tipStatus === "ELIGIBLE" && b.tipEligibleUntil)
      .map(b => Date.parse(b.tipEligibleUntil!)).filter(t => t > now).sort((a,b) => a-b)[0];
    if (!next) return;
    const timer = window.setTimeout(() => setDeadlineTick(v => v+1), next-now+50);
    return () => window.clearTimeout(timer);
  }, [completed, deadlineTick]);

  const postTripReviewRides = useMemo(() => {
    return completed
      .filter(
        (b) =>
          isWithinPostTripReviewWindow(b) &&
          !dismissedTipReviewByRideId[b.rideId]
      )
      .sort((a, b) => {
        const da = safeDate(a.tripCompletedAt)?.getTime() ?? 0;
        const db = safeDate(b.tripCompletedAt)?.getTime() ?? 0;
        return db - da;
      });
  }, [completed, dismissedTipReviewByRideId, deadlineTick]);

  const postTripReviewRideIds = useMemo(
    () => new Set(postTripReviewRides.map((b) => b.rideId)),
    [postTripReviewRides]
  );

  const completedHistory = useMemo(
    () => completed.filter((b) => !postTripReviewRideIds.has(b.rideId)),
    [completed, postTripReviewRideIds]
  );

  const cancelledCount = cancelled.length;
  const total = bookings.length;

  const filterNow = new Date();
  const filteredUpcoming = upcoming.filter((b) => matchesRideFilters(b, "UPCOMING", rideFilters.UPCOMING, filterNow));
  const filteredCompleted = completedHistory.filter((b) => matchesRideFilters(b, "COMPLETED", rideFilters.COMPLETED, filterNow));
  const filteredCancelled = cancelled.filter((b) => matchesRideFilters(b, "CANCELLED", rideFilters.CANCELLED, filterNow));

  const totalCompletedShown = filteredCompleted.length;
  const totalMiles = filteredCompleted.reduce((sum, b) => sum + (b.distanceMiles ?? 0), 0);

  type RecordedNet = { completedNet: Record<string, { cents: number; review: boolean; known: boolean }>; limited: boolean };
  const [billing, setBilling] = useState<RecordedNet | "error" | null>(null);
  const historyKey = JSON.stringify(completedHistory.map(b =>
    [b.rideId, b.tipStatus, b.refundIssuedAt, getDisplayFareCents(b)]));
  useEffect(() => {
    if (activeTab !== "COMPLETED") return;
    const controller = new AbortController();
    setBilling(null);
    fetch("/api/account/billing/rider?take=1000&view=completed-net", {
      cache: "no-store", signal: controller.signal,
    }).then(async res => {
      const result = await res.json();
      if (!res.ok || !result.ok || !result.completedNet) throw Error("Billing unavailable");
      if (!controller.signal.aborted) setBilling(result);
    }).catch(() => { if (!controller.signal.aborted) setBilling("error"); });
    return () => controller.abort();
  }, [activeTab, historyKey]);
  const recorded = billing && billing !== "error" ? billing.completedNet : null;
  const reviewCount = filteredCompleted.filter(b => !recorded?.[b.rideId] || recorded[b.rideId].review).length;
  const recordedCents = filteredCompleted.reduce((sum,b) => sum + (recorded?.[b.rideId]?.cents ?? 0), 0);
  const incomplete = reviewCount > 0 || (billing && billing !== "error" && billing.limited);

  const avgMiles = totalCompletedShown ? totalMiles / totalCompletedShown : 0;

  function handleSelectTipPercent(rideId: string, percent: TipPercent) {
    setSelectedTipPercentByRideId((prev) => ({ ...prev, [rideId]: percent }));
  }

  async function handleSkipTipReview(rideId: string) {
    try {
      setTipBusyRideId(rideId);
      setToastMessage(null);

      const res = await fetch("/api/rider/skip-tip", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ rideId }),
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data?.ok) {
        setToastVariant("error");
        setToastMessage(data?.error || "Failed to skip tip.");
        return;
      }

      setDismissedTipReviewByRideId((prev) => ({ ...prev, [rideId]: true }));
      setSelectedTipPercentByRideId((prev) => ({ ...prev, [rideId]: null }));

      setToastVariant("success");
      setToastMessage("Tip skipped.");

      await refreshBookings({ silent: true });
    } catch (err) {
      console.error("Skip tip error:", err);
      setToastVariant("error");
      setToastMessage("Failed to skip tip.");
    } finally {
      setTipBusyRideId(null);
    }
  }

  async function handleSubmitTip(booking: Booking) {
    const rideId = booking.rideId;
    const percent = selectedTipPercentByRideId[rideId] ?? null;
    const fareCents = getDisplayFareCents(booking) ?? 0;
    const tipCents = getTipAmountCents(fareCents, percent);

    if (!percent || tipCents <= 0) {
      setToastVariant("error");
      setToastMessage("Please choose a tip amount first.");
      return;
    }

    try {
      setTipBusyRideId(rideId);
      setToastMessage(null);

      const res = await fetch("/api/rider/add-tip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rideId,
          tipAmountCents: tipCents,
          tipPercent: percent,
        }),
      });

      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string; stripeStatus?: string }
        | null;

      if (!res.ok || !data?.ok) {
        setToastVariant("error");
        setToastMessage(data?.error || "Failed to process tip.");
        return;
      }

      setDismissedTipReviewByRideId((prev) => ({ ...prev, [rideId]: true }));
      setSelectedTipPercentByRideId((prev) => ({ ...prev, [rideId]: null }));
      setToastVariant("success");
      setToastMessage(`Tip of $${formatMoney(tipCents)} charged successfully.`);

      await refreshBookings({ silent: true });
    } catch (err) {
      console.error("Error submitting tip:", err);
      setToastVariant("error");
      setToastMessage("Failed to process tip.");
    } finally {
      setTipBusyRideId(null);
    }
  }

  async function handleAction(bookingOrRideId: string, action: "cancel" | "complete", confirmation?: RiderCancellationConfirmation) {
    try {
      setActionBusyId(bookingOrRideId);
      setError(null);

      const endpoint = action === "cancel" ? "/api/rider/bookings/cancel" : "/api/rider/bookings/complete";

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId: bookingOrRideId, ...(action === "cancel" ? { confirmation } : {}) }),
      });

      const data: { ok?: boolean; error?: string; paymentCancellation?: string } | null = await res.json().catch(() => null);

      if (!res.ok || !data?.ok) {
        if (action === "cancel" && res.status === 409) await refreshBookings({ silent: true });
        setError(data?.error || `Failed to ${action} booking.`);
        return;
      }

      await refreshBookings({ silent: true });
      if (action === "cancel" && data.paymentCancellation === "REVIEW_REQUIRED") {
        setError("Your ride was cancelled. Payment processing needs review. If a cancellation fee is outstanding, resolve it before requesting another ride.");
      }
    } catch (err) {
      console.error(`Error trying to ${action} booking:`, err);
      setError(`Unexpected error while trying to ${action} booking.`);
    } finally {
      setActionBusyId(null);
    }
  }

  async function handleRequestCompleteTrip(rideId: string) {
    try {
      setRequestCompleteBusyRideId(rideId);
      setToastMessage(null);

      const res = await fetch("/api/rider/request-complete-trip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rideId }),
      });

      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;

      if (!res.ok || !data?.ok) {
        setToastVariant("error");
        setToastMessage(data?.error || "Failed to send completion request.");
        return;
      }

      setRequestCompleteSentByRideId((prev) => ({ ...prev, [rideId]: true }));
      setToastVariant("success");
      setToastMessage("Completion request sent to your driver.");
    } catch (err) {
      console.error("Error requesting trip completion:", err);
      setToastVariant("error");
      setToastMessage("Failed to send completion request.");
    } finally {
      setRequestCompleteBusyRideId(null);
    }
  }

  async function handleResendReceipt(bookingId: string) {
    try {
      setReceiptBusyId(bookingId);
      setToastMessage(null);

      const res = await fetch("/api/rider/resend-receipt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bookingId }),
      });

      if (!res.ok) {
        setToastVariant("error");
        setToastMessage("Failed to resend receipt.");
        return;
      }

      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) {
        setToastVariant("error");
        setToastMessage(data.error || "Failed to resend receipt.");
        return;
      }

      setToastVariant("success");
      setToastMessage("Receipt sent to your email.");
    } catch (err) {
      console.error("Error resending receipt:", err);
      setToastVariant("error");
      setToastMessage("Failed to resend receipt.");
    } finally {
      setReceiptBusyId(null);
    }
  }

  function handleExportRideCsv(tab: RideTab) {
    if (tab === "COMPLETED") {
      handleExportCompletedCsv();
      return;
    }

    const rides = tab === "UPCOMING" ? [...activeRides, ...filteredUpcoming] : filteredCancelled;
    if (!rides.length) return;

    const rows: string[][] = [
      ["Ride ID", "Booking ID", "From", "To", "Scheduled time", "Trip started",
        ...(tab === "CANCELLED" ? ["Cancellation time"] : []), "Ride status", "Booking status", "Driver", "Payment method",
        "Recorded estimated fare (not a charge)", "Passengers"],
      ...rides.map((b) => {
        const estimate = getEffectiveFareCents(b);
        return [
          b.rideId, b.bookingId ?? "", b.originCity, b.destinationCity,
          formatDateTime(b.departureTime) ?? "", formatDateTime(b.tripStartedAt) ?? "",
          ...(tab === "CANCELLED" ? [formatDateTime(b.cancelledAt) ?? ""] : []),
          b.rideStatus, b.status, b.driverName ?? "", getDisplayPaymentLabel(b),
          // The active meter is not represented by the stored booking estimate.
          b.rideStatus !== "IN_ROUTE" && estimate != null ? `$${formatMoney(estimate)}` : "",
          b.passengerCount != null ? String(b.passengerCount) : "",
        ];
      }),
    ];
    downloadRideCsv(rows, tab === "UPCOMING" ? "upcoming-rides.csv" : "cancelled-rides.csv");
  }

  function handleExportCompletedCsv() {
    if (!filteredCompleted.length) return;

    const rows: string[][] = [
      [
        "Ride ID",
        "Booking ID",
        "From",
        "To",
        "Scheduled time",
        "Trip started",
        "Trip completed",
        "Distance (miles)",
        "Payment",
        "Displayed fare",
        "Recorded net (USD)",
        "Billing review",
        "Base fare",
        "Processor fare",
        "Passengers",
      ],
      ...filteredCompleted.map((b) => {
        const base = typeof getBaseFareCents(b) === "number" ? `$${formatMoney(getBaseFareCents(b)!)}` : "";
        const processor =
          typeof getEffectiveFareCents(b) === "number" ? `$${formatMoney(getEffectiveFareCents(b)!)}` : "";
        const display =
          typeof getDisplayFareCents(b) === "number" ? `$${formatMoney(getDisplayFareCents(b)!)}` : "";

        return [
          b.rideId,
          b.bookingId ?? "",
          b.originCity,
          b.destinationCity,
          formatDateTime(b.departureTime) ?? "",
          formatDateTime(b.tripStartedAt) ?? "",
          formatDateTime(b.tripCompletedAt) ?? "",
          b.distanceMiles != null ? b.distanceMiles.toFixed(2) : "",
          getDisplayPaymentLabel(b),
          display,
          recorded?.[b.rideId]?.known ? formatMoney(recorded[b.rideId].cents) : "",
          !recorded?.[b.rideId] ? "Unavailable" : recorded[b.rideId].review ? "Review required" : "",
          base,
          processor,
          b.passengerCount != null ? String(b.passengerCount) : "",
        ];
      }),
    ];

    downloadRideCsv(rows, "completed-rides.csv");
  }

  return (
    <main
      style={{
        maxWidth: 1100,
        margin: "0 auto",
        padding: "24px 16px 40px",
        fontFamily: "system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
      }}
    >
      <header
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: 16,
          marginBottom: 24,
        }}
      >
        <div>
          <h1 style={{ fontSize: 30, fontWeight: 700, marginBottom: 6 }}>Rider portal</h1>
          <p style={{ margin: 0, color: "#555", maxWidth: 520, fontSize: 14 }}>
            Track your upcoming and completed rides, chat with drivers, and manage your trips.
          </p>
        </div>

        {fareBlocked ? <a href="#fare-balance" className="font-semibold text-indigo-700 underline">Resolve balance to book</a> :
          <Link href="/" className="rounded-full bg-indigo-600 px-5 py-3 text-sm font-semibold text-white shadow-md hover:bg-indigo-700">
            Request a new ride
          </Link>}
      </header>
      <FareBalances blockedAction={setFareBlocked} settledAction={()=>void refreshBookings({silent:true})} />

      <section
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
          gap: 12,
          marginBottom: 16,
        }}
      >
        <SummaryCard label="Active rides" value={activeRides.length} />
        <SummaryCard label="Upcoming rides" value={upcoming.length} />
        <SummaryCard label="Completed rides" value={completed.length} />
        <SummaryCard label="Cancelled rides" value={cancelledCount} />
        <SummaryCard label="Total bookings" value={total} />
      </section>

      {toastMessage && (
        <p
          style={{
            margin: "4px 0 16px",
            fontSize: 14,
            color: toastVariant === "success" ? "#15803d" : "#dc2626",
          }}
        >
          {toastMessage}
        </p>
      )}

      {liveRideBannerMessage && (
        <div
          style={{
            marginBottom: 16,
            padding: "12px 14px",
            borderRadius: 12,
            border: "1px solid #86efac",
            background: "#ecfdf5",
            color: "#166534",
            fontSize: 14,
            fontWeight: 600,
            boxShadow: "0 8px 20px rgba(34,197,94,0.08)",
          }}
        >
          {liveRideBannerMessage}
        </div>
      )}

      {postTripReviewRides.length > 0 && (
        <section style={{ marginBottom: 24 }}>
          <SectionHeader
            title="Just completed"
            subtitle="Review your finished trip and add a tip before it moves into your completed history."
          />

          <PostTripReviewList
            bookings={postTripReviewRides}
            selectedTipPercentByRideId={selectedTipPercentByRideId}
            tipBusyRideId={tipBusyRideId}
            onSelectTipPercent={handleSelectTipPercent}
            onSkipTipReview={handleSkipTipReview}
            onSubmitTip={handleSubmitTip}
          />
        </section>
      )}

      {loading && <p>Loading your bookings...</p>}
      {!loading && error && <p style={{ color: "red", marginBottom: 16 }}>{error}</p>}

      {!loading && !error && (
        <>
          <div
            style={{
              display: "flex",
              gap: 16,
              borderBottom: "1px solid #e5e7eb",
              marginBottom: 16,
              marginTop: 4,
              fontSize: 14,
            }}
          >
            <button
              type="button"
              onClick={() => setActiveTab("UPCOMING")}
              style={{
                border: "none",
                background: "transparent",
                padding: "8px 0",
                cursor: "pointer",
                fontWeight: activeTab === "UPCOMING" ? 700 : 500,
                color: activeTab === "UPCOMING" ? "#111827" : "#6b7280",
                borderBottom: activeTab === "UPCOMING" ? "2px solid #111827" : "2px solid transparent",
              }}
            >
              Upcoming ({upcoming.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("COMPLETED")}
              style={{
                border: "none",
                background: "transparent",
                padding: "8px 0",
                cursor: "pointer",
                fontWeight: activeTab === "COMPLETED" ? 700 : 500,
                color: activeTab === "COMPLETED" ? "#111827" : "#6b7280",
                borderBottom: activeTab === "COMPLETED" ? "2px solid #111827" : "2px solid transparent",
              }}
            >
              Completed ({completedHistory.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("CANCELLED")}
              style={{
                border: "none",
                background: "transparent",
                padding: "8px 0",
                cursor: "pointer",
                fontWeight: activeTab === "CANCELLED" ? 700 : 500,
                color: activeTab === "CANCELLED" ? "#111827" : "#6b7280",
                borderBottom: activeTab === "CANCELLED" ? "2px solid #111827" : "2px solid transparent",
              }}
            >
              Cancelled ({cancelledCount})
            </button>
          </div>

          {activeTab === "UPCOMING" && (
            <section ref={activeRideSectionRef}>
              <SectionHeader
                title="Upcoming rides"
                subtitle={activeRides.length > 0 ? "Your active and upcoming rides." : "Your next rides."}
              />

              <RideFilterControls
                tab="UPCOMING"
                filters={rideFilters.UPCOMING}
                onChange={(changes) => updateRideFilters("UPCOMING", changes)}
                shown={filteredUpcoming.length}
                total={upcoming.length}
                onExport={() => handleExportRideCsv("UPCOMING")}
                exportCount={activeRides.length + filteredUpcoming.length}
              />
              {activeRides.length > 0 && (
                <div
                  style={{
                    marginBottom: 14,
                    padding: "10px 14px",
                    borderRadius: 999,
                    background: "#ecfdf5",
                    border: "1px solid #bbf7d0",
                    fontSize: 13,
                    color: "#166534",
                    fontWeight: 600,
                  }}
                >
                  <span
                    style={{
                      display: "inline-block",
                      width: 8,
                      height: 8,
                      borderRadius: "999px",
                      backgroundColor: "#22c55e",
                      marginRight: 8,
                    }}
                  />
                  Your driver started the trip. Meter is running.
                </div>
              )}

              {filteredUpcoming.length === 0 && activeRides.length === 0 ? (
                <EmptyState message={upcoming.length ? "No upcoming rides match these filters." : "You have no upcoming rides."} />
              ) : (
                <>
                  {activeRides.length > 0 && (
                    <>
                      <h3 style={{ margin: "8px 0 6px", fontSize: 15, fontWeight: 700 }}>Active ride</h3>

                      <RideList
                        bookings={activeRides}
                        allowChat
                        showActions
                        onCancel={(id) => { if (actionBusyId === null) setCancelTargetId(id); }}
                        onComplete={(bookingId) => handleAction(bookingId, "complete")}
                        onRequestCompleteTrip={handleRequestCompleteTrip}
                        requestCompleteBusyRideId={requestCompleteBusyRideId}
                        requestCompleteSentByRideId={requestCompleteSentByRideId}
                        actionBusyId={actionBusyId}
                        expandedBookingId={expandedBookingId}
                        onToggleExpand={(id) => setExpandedBookingId((curr) => (curr === id ? null : id))}
                        onOpenChat={openChat}
                        chatNotifications={chatNotifications}
                        onResendReceipt={handleResendReceipt}
                        receiptBusyId={receiptBusyId}
                      />

                      <div style={{ height: 16 }} />
                    </>
                  )}

                  {filteredUpcoming.length > 0 && (
                    <>
                      <h3 style={{ margin: "8px 0 6px", fontSize: 15, fontWeight: 700 }}>Upcoming rides</h3>

                      <RideList
                        bookings={filteredUpcoming}
                        allowChat
                        showActions
                        onCancel={(id) => { if (actionBusyId === null) setCancelTargetId(id); }}
                        onComplete={(bookingId) => handleAction(bookingId, "complete")}
                        onRequestCompleteTrip={handleRequestCompleteTrip}
                        requestCompleteBusyRideId={requestCompleteBusyRideId}
                        requestCompleteSentByRideId={requestCompleteSentByRideId}
                        actionBusyId={actionBusyId}
                        expandedBookingId={expandedBookingId}
                        onToggleExpand={(id) => setExpandedBookingId((curr) => (curr === id ? null : id))}
                        onOpenChat={openChat}
                        chatNotifications={chatNotifications}
                        onResendReceipt={handleResendReceipt}
                        receiptBusyId={receiptBusyId}
                      />
                    </>
                  )}
                </>
              )}
            </section>
          )}

          {activeTab === "CANCELLED" && (
            <section>
              <SectionHeader
                title="Cancelled rides"
                subtitle="Your cancelled ride requests, ordered by cancellation date (newest first). Payment details are available in Account billing."
              />
              <RideFilterControls
                tab="CANCELLED"
                filters={rideFilters.CANCELLED}
                onChange={(changes) => updateRideFilters("CANCELLED", changes)}
                shown={filteredCancelled.length}
                total={cancelled.length}
                onExport={() => handleExportRideCsv("CANCELLED")}
                exportCount={filteredCancelled.length}
              />
              {cancelled.some((b) => !safeDate(b.cancelledAt)) && (
                <p style={{ fontSize: 12, color: "#6b7280", marginBottom: 12 }}>
                  {cancelled.filter((b) => !safeDate(b.cancelledAt)).length} cancellation(s) have no confirmed cancellation date. Select All time to see them.
                </p>
              )}
              {filteredCancelled.length === 0 ? (
                <EmptyState message={cancelled.length ? "No cancelled rides match these filters." : "You have no cancelled rides."} />
              ) : (
                <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
                  {filteredCancelled.map((b) => {
                    const estimate = getEffectiveFareCents(b);
                    return (
                      <li key={b.rideId} style={{ border: "1px solid #fecaca", borderRadius: 12, padding: 14, marginBottom: 12, background: "#fef2f2" }}>
                        <div style={{ fontWeight: 700, overflowWrap: "anywhere" }}>
                          {b.originCity} {"\u2192"} {b.destinationCity}
                        </div>
                        <div style={{ fontSize: 13, color: "#4b5563", marginTop: 4, fontWeight: 600 }}>
                          Cancelled: {formatDateTime(b.cancelledAt) ?? "Date unavailable"}
                        </div>
                        <div style={{ fontSize: 13, color: "#4b5563" }}>
                          Scheduled: {formatDateTime(b.departureTime) ?? "Not available"}
                        </div>
                        {estimate !== null && (
                          <div style={{ fontSize: 13, color: "#4b5563" }}>
                            Recorded estimated fare: ${formatMoney(estimate)} (not a charge)
                          </div>
                        )}
                        {b.driverName && <div style={{ fontSize: 12, color: "#6b7280" }}>Driver: {b.driverName}</div>}
                        <div style={{ fontSize: 12, color: "#6b7280" }}>Payment method: {b.paymentType ?? "Unknown"}</div>
                        <div style={{ marginTop: 6, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12 }}>
                          <span style={{ fontSize: 12, fontWeight: 600, color: "#b91c1c" }}>CANCELLED</span>
                          <Link href="/account/billing" style={{ fontSize: 12, color: "#4f46e5" }}>Account billing</Link>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}

          {activeTab === "COMPLETED" && (
            <section>
              <SectionHeader title="Completed rides" subtitle="Your ride history and receipts." />

              <div
                style={{
                  position: "sticky",
                  top: 56,
                  zIndex: 10,
                  background: "#f9fafb",
                  padding: "8px 0 10px",
                  marginBottom: 8,
                }}
              >
                <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 8, fontSize: 12 }}>
                  <MiniStat label="Rides shown" value={String(totalCompletedShown)} />
                  <MiniStat label="Total miles" value={totalMiles ? totalMiles.toFixed(2) : "0.00"} />
                  <MiniStat label={recorded && incomplete ? "Recorded net (partial)" : "Recorded net"}
                    value={!billing ? "Loading…" : billing === "error" ? "Unavailable" : `$${formatMoney(recordedCents)}`} />
                  <MiniStat label="Avg. miles / ride" value={avgMiles ? avgMiles.toFixed(2) : "0.00"} />
                </div>

                <p className="mb-2 text-xs text-slate-600">
                  Recorded net includes confirmed payments after refunds for the completed rides shown. Cancellation fees are separate.{" "}
                  {billing === "error" ? "Could not load payments. " : recorded && incomplete
                    ? "Some records are missing, under review or outside the payment history limit. " : ""}
                  <Link href="/account/billing" className="underline">Account billing</Link>
                </p>
                <RideFilterControls
                  tab="COMPLETED"
                  filters={rideFilters.COMPLETED}
                  onChange={(changes) => updateRideFilters("COMPLETED", changes)}
                  shown={filteredCompleted.length}
                  total={completedHistory.length}
                  onExport={() => handleExportRideCsv("COMPLETED")}
                  exportCount={filteredCompleted.length}
                />

              </div>

              {filteredCompleted.length === 0 ? (
                <p style={{ color: "#555", fontSize: 14 }}>No completed rides match this filter.</p>
              ) : (
                <RideList
                  bookings={filteredCompleted}
                  compact
                  allowChat
                  showActions={false}
                  expandedBookingId={expandedBookingId}
                  onToggleExpand={(id) => setExpandedBookingId((curr) => (curr === id ? null : id))}
                  onOpenChat={openChat}
                  chatNotifications={chatNotifications}
                  onResendReceipt={handleResendReceipt}
                  receiptBusyId={receiptBusyId}
                />
              )}
            </section>
          )}
        </>
      )}

      {cancelTargetId !== null && cancelTarget && canCancelRiderRide(cancelTarget) && actionBusyId === null && (
        <RideCancellationDialog
          key={cancelTargetId}
          bookingId={cancelTargetId}
          rideId={cancelTarget.rideId}
          onKeepRide={() => setCancelTargetId(null)}
          onConfirm={(confirmation) => {
            setCancelTargetId(null);
            if (canCancelRiderRide(cancelTarget) && actionBusyId === null) {
              void handleAction(cancelTargetId, "cancel", confirmation);
            }
          }}
        />
      )}
      {activeChat && (
        <ChatOverlay
          conversationId={activeChat.conversationId}
          readOnly={activeChat.readOnly}
          onClose={() => setActiveChat(null)}
        />
      )}
    </main>
  );
}

function PostTripReviewList(props: {
  bookings: Booking[];
  selectedTipPercentByRideId: Record<string, TipPercent | null>;
  tipBusyRideId: string | null;
  onSelectTipPercent: (rideId: string, percent: TipPercent) => void;
  onSkipTipReview: (rideId: string) => void | Promise<void>;
  onSubmitTip: (booking: Booking) => void | Promise<void>;
}) {
  const {
    bookings,
    selectedTipPercentByRideId,
    tipBusyRideId,
    onSelectTipPercent,
    onSkipTipReview,
    onSubmitTip,
  } = props;

  return (
    <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {bookings.map((b) => {
        const finalFareCents = getDisplayFareCents(b) ?? 0;
        const selectedPercent = selectedTipPercentByRideId[b.rideId] ?? null;
        const tipCents = getTipAmountCents(finalFareCents, selectedPercent);
        const totalWithTipCents = finalFareCents + tipCents;
        const completedLabel = formatDateTime(b.tripCompletedAt);
        const isBusy = tipBusyRideId === b.rideId;

        return (
          <li
            key={`post-trip-${b.rideId}`}
            style={{
              border: "1px solid #dbeafe",
              borderRadius: 18,
              padding: 18,
              marginBottom: 16,
              background: "linear-gradient(180deg, #ffffff 0%, #f8fbff 100%)",
              boxShadow: "0 12px 28px rgba(15,23,42,0.06)",
            }}
          >
            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.2, color: "#0f172a" }}>
                Trip completed
              </div>
              <div style={{ fontSize: 16, fontWeight: 700, marginTop: 8 }}>
                {b.originCity} → {b.destinationCity}
              </div>
              <div style={{ fontSize: 13, color: "#4b5563", marginTop: 4 }}>
                {completedLabel ? `Completed: ${completedLabel}` : "Trip completed"}
              </div>
              {b.driverName ? (
                <div style={{ fontSize: 13, color: "#6b7280", marginTop: 4 }}>
                  Driver: {b.driverName}
                </div>
              ) : null}
              <PaymentBadge booking={b} />
            </div>

            <RiderTripMeter
              status="COMPLETED"
              rideId={b.rideId}
              paymentType={b.paymentType ?? null}
              cashDiscountBps={b.cashDiscountBps ?? null}
              driverName={b.driverName}
            />

            <div
              style={{
                marginTop: 16,
                border: "1px solid #c7d2fe",
                borderRadius: 16,
                padding: 18,
                background: "#eef2ff",
              }}
            >
              <div style={{ fontSize: 22, fontWeight: 800, marginBottom: 6, color: "#312e81" }}>
                Add a tip for your driver
              </div>

              <div style={{ fontSize: 14, color: "#4338ca", marginBottom: 14 }}>
                Show appreciation with a quick tip before this ride moves to your completed history.
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
                {[10, 15, 20].map((pct) => {
                  const active = selectedPercent === pct;
                  return (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => onSelectTipPercent(b.rideId, pct as TipPercent)}
                      disabled={isBusy}
                      style={{
                        padding: "12px 16px",
                        minWidth: 120,
                        borderRadius: 999,
                        border: active ? "2px solid #111827" : "1px solid #c7d2fe",
                        background: active ? "#111827" : "#ffffff",
                        color: active ? "#ffffff" : "#111827",
                        fontSize: 15,
                        fontWeight: 700,
                        cursor: isBusy ? "not-allowed" : "pointer",
                        boxShadow: active ? "0 8px 18px rgba(15,23,42,0.18)" : "none",
                        opacity: isBusy ? 0.65 : 1,
                      }}
                    >
                      {pct}% ({`$${formatMoney(getTipAmountCents(finalFareCents, pct as TipPercent))}`})
                    </button>
                  );
                })}
              </div>

              <div
                style={{
                  display: "flex",
                  flexWrap: "wrap",
                  gap: 10,
                  alignItems: "center",
                  marginBottom: 16,
                  padding: "12px 14px",
                  borderRadius: 12,
                  background: "#ffffff",
                  border: "1px solid #c7d2fe",
                  fontSize: 15,
                }}
              >
                <span>
                  Ride fare: <strong>${formatMoney(finalFareCents)}</strong>
                </span>

                {selectedPercent ? (
                  <>
                    <span>
                      Tip: <strong>${formatMoney(tipCents)}</strong>
                    </span>
                    <span>
                      Total after tip: <strong>${formatMoney(totalWithTipCents)}</strong>
                    </span>
                  </>
                ) : (
                  <span style={{ color: "#4b5563" }}>Choose a tip amount to continue</span>
                )}
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                <button
                  type="button"
                  onClick={() => onSubmitTip(b)}
                  style={{
                    padding: "12px 18px",
                    borderRadius: 999,
                    border: "1px solid #4f46e5",
                    background: selectedPercent && !isBusy ? "#4f46e5" : "#c7d2fe",
                    color: "#ffffff",
                    fontSize: 15,
                    fontWeight: 700,
                    cursor: selectedPercent && !isBusy ? "pointer" : "not-allowed",
                    boxShadow: selectedPercent && !isBusy ? "0 10px 22px rgba(79,70,229,0.22)" : "none",
                  }}
                  disabled={!selectedPercent || isBusy}
                >
                  {isBusy ? "Charging..." : "Add tip and charge"}
                </button>

                <button
                  type="button"
                  onClick={() => onSkipTipReview(b.rideId)}
                  disabled={isBusy}
                  style={{
                    padding: "12px 18px",
                    borderRadius: 999,
                    border: "1px solid #d1d5db",
                    background: "#ffffff",
                    color: "#111827",
                    fontSize: 15,
                    fontWeight: 600,
                    cursor: isBusy ? "not-allowed" : "pointer",
                    opacity: isBusy ? 0.65 : 1,
                  }}
                >
                  {isBusy ? "Please wait..." : "Skip tip and pay"}
                </button>
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function SummaryCard(props: { label: string; value: number }) {
  const { label, value } = props;
  return (
    <div
      style={{
        borderRadius: 12,
        border: "1px solid #e5e7eb",
        padding: "14px 16px",
        background: "#f9fafb",
        minHeight: 78,
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
      }}
    >
      <div style={{ fontSize: 12, textTransform: "uppercase", color: "#6b7280", fontWeight: 600 }}>{label}</div>
      <div style={{ fontSize: 28, fontWeight: 700 }}>{value}</div>
    </div>
  );
}

function SectionHeader(props: { title: string; subtitle?: string }) {
  const { title, subtitle } = props;
  return (
    <div style={{ marginBottom: 10 }}>
      <h2 style={{ margin: 0, fontSize: 20, fontWeight: 750 }}>{title}</h2>
      {subtitle && <p style={{ margin: "4px 0 0", fontSize: 14, color: "#6b7280" }}>{subtitle}</p>}
    </div>
  );
}

function EmptyState(props: { message: string; actionLabel?: string; actionHref?: string }) {
  const { message, actionLabel, actionHref } = props;
  return (
    <div
      style={{
        borderRadius: 10,
        border: "1px dashed #e5e7eb",
        padding: 16,
        background: "#f9fafb",
        fontSize: 14,
        color: "#4b5563",
      }}
    >
      <p style={{ margin: 0, marginBottom: actionLabel ? 8 : 0 }}>{message}</p>
      {actionLabel && actionHref && (
        <a href={actionHref}>
          <button
            type="button"
            style={{
              marginTop: 4,
              padding: "6px 12px",
              borderRadius: 999,
              border: "1px solid #d1d5db",
              background: "#fff",
              fontSize: 13,
              cursor: "pointer",
            }}
          >
            {actionLabel}
          </button>
        </a>
      )}
    </div>
  );
}

function MiniStat(props: { label: string; value: string }) {
  const { label, value } = props;
  return (
    <div style={{ padding: "6px 10px", borderRadius: 999, border: "1px solid #e5e7eb", background: "#ffffff" }}>
      <span style={{ fontSize: 11, color: "#6b7280", marginRight: 6 }}>{label}:</span>
      <span style={{ fontSize: 12, fontWeight: 600 }}>{value}</span>
    </div>
  );
}

// CSV quoting does not by itself prevent spreadsheet formula execution.
function escapeRideCsvCell(cell: string): string {
  const value = String(cell ?? "");
  const safe = /^[\s\uFEFF]*[=+@-]/.test(value) || /^[\t\r\n]/.test(value)
    ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function downloadRideCsv(rows: string[][], filename: string) {
  const csv = rows.map((row) => row.map(escapeRideCsvCell).join(",")).join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

function RideFilterControls({ tab, filters, onChange, shown, total, onExport, exportCount }: {
  tab: RideTab;
  filters: RideFilters;
  onChange: (changes: Partial<RideFilters>) => void;
  shown: number;
  total: number;
  onExport: () => void;
  exportCount: number;
}) {
  const invalidRange = Boolean(filters.draftFrom && filters.draftTo && filters.draftFrom > filters.draftTo);
  const options: Array<{ value: RideDateFilter; label: string }> = [
    { value: "LAST_7", label: "Last 7 days" },
    { value: "LAST_30", label: "Last 30 days" },
    ...(tab === "UPCOMING" ? ([{ value: "NEXT_7", label: "Next 7 days" }, { value: "NEXT_30", label: "Next 30 days" }] as const) : []),
    { value: "ALL", label: "All time" },
    { value: "CUSTOM", label: "Custom" },
  ];
  const inputStyle = { borderRadius: 999, border: "1px solid #d1d5db", padding: "6px 10px", fontSize: 12, maxWidth: "100%" } as const;
  return (
    <div style={{ marginBottom: 12, display: "grid", gap: 8 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
        {options.map(({ value, label }) => (
          <FilterPill key={value} label={label} active={filters.date === value} onClick={() => onChange({ date: value })} />
        ))}
      </div>
      {filters.date === "CUSTOM" && (
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, fontSize: 12 }}>
          <label>From <input aria-label="From date" type="date" value={filters.draftFrom} onChange={(e) => onChange({ draftFrom: e.target.value })} style={inputStyle} /></label>
          <label>To <input aria-label="To date" type="date" value={filters.draftTo} onChange={(e) => onChange({ draftTo: e.target.value })} style={inputStyle} /></label>
          <button type="button" disabled={invalidRange} onClick={() => onChange({ from: filters.draftFrom, to: filters.draftTo })} style={inputStyle}>Apply</button>
          <button type="button" onClick={() => onChange({ from: "", to: "", draftFrom: "", draftTo: "" })} style={inputStyle}>Clear</button>
          {invalidRange && <span role="alert" style={{ color: "#b91c1c" }}>From date must be on or before To date.</span>}
        </div>
      )}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
        <input type="search" aria-label="Search by address" placeholder="Search by address" value={filters.search}
          onChange={(e) => onChange({ search: e.target.value })} style={{ ...inputStyle, flex: "1 1 180px", minWidth: 0 }} />
        <select aria-label="Payment method" value={filters.method} onChange={(e) => onChange({ method: e.target.value as RideFilters["method"] })} style={inputStyle}>
          <option value="ALL">All payment methods</option>
          <option value="CARD">Card</option>
          <option value="CASH">Cash</option>
          <option value="UNKNOWN">Unknown</option>
        </select>
        <button type="button" onClick={() => onChange(defaultRideFilters(tab))} style={inputStyle}>Reset filters</button>
        <button type="button" onClick={onExport} disabled={exportCount === 0}
          title={`Export ${exportCount} displayed rides`}
          style={{ ...inputStyle, background: exportCount ? "#ffffff" : "#f3f4f6",
            color: exportCount ? "#111827" : "#9ca3af", cursor: exportCount ? "pointer" : "not-allowed" }}>
          Export CSV
        </button>
      </div>
      <div style={{ fontSize: 12, color: "#6b7280" }}>
        Showing {shown} of {total} {tab === "UPCOMING" ? "upcoming" : tab === "CANCELLED" ? "cancelled" : "completed"} rides.
        {tab === "UPCOMING" ? " Uses scheduled date; active rides are not filtered." : tab === "CANCELLED" ? " Uses recorded cancellation date. Undated cancellations are visible under All time." : " Uses completion date when available."}
      </div>
    </div>
  );
}

function FilterPill(props: { label: string; active: boolean; onClick: () => void }) {
  const { label, active, onClick } = props;
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        padding: "6px 10px",
        borderRadius: 999,
        border: active ? "1px solid #111827" : "1px solid #d1d5db",
        background: active ? "#111827" : "#ffffff",
        color: active ? "#ffffff" : "#111827",
        fontSize: 12,
        cursor: "pointer",
      }}
    >
      {label}
    </button>
  );
}

function RideList(props: {
  bookings: Booking[];
  compact?: boolean;
  allowChat?: boolean;
  showActions?: boolean;
  onCancel?: (idForApi: string) => void;
  onComplete?: (bookingId: string) => void;
  onRequestCompleteTrip?: (rideId: string) => void;
  requestCompleteBusyRideId?: string | null;
  requestCompleteSentByRideId?: Record<string, boolean>;
  actionBusyId?: string | null;
  expandedBookingId?: string | null;
  onToggleExpand?: (id: string) => void;
  onOpenChat?: (conversationId: string, readOnly: boolean) => void;
  chatNotifications?: Record<string, number>;
  onResendReceipt?: (bookingId: string) => void;
  receiptBusyId?: string | null;
}) {
  const {
    bookings,
    allowChat = false,
    showActions = false,
    onCancel,
    onComplete,
    onRequestCompleteTrip,
    requestCompleteBusyRideId,
    requestCompleteSentByRideId,
    actionBusyId,
    expandedBookingId,
    onToggleExpand,
    onOpenChat,
    chatNotifications,
    onResendReceipt,
    receiptBusyId,
  } = props;

  const router = useRouter();

  return (
    <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
      {bookings.map((b) => {
        const scheduledLabel = formatDateTime(b.departureTime);
        const startedLabel = formatDateTime(b.tripStartedAt);
        const completedLabel = formatDateTime(b.tripCompletedAt);

        const isExpanded = expandedBookingId === b.id;
        const isInRoute = b.rideStatus === "IN_ROUTE";
        const isCompleted = b.status === "COMPLETED" || b.rideStatus === "COMPLETED";
        const isCancelled = b.status === "CANCELLED";
        const hasRealBooking = !!b.bookingId;

        const cancelKey = b.isRideOnly || !b.bookingId ? b.id : b.bookingId;
        const busy = actionBusyId != null && actionBusyId === cancelKey;

        const canChat = allowChat && !!b.conversationId;
        const unread = b.conversationId && chatNotifications ? chatNotifications[b.conversationId] ?? 0 : 0;

        const receiptBusy = receiptBusyId != null && hasRealBooking && receiptBusyId === b.bookingId;

        const displayFare = getDisplayFareCents(b);
        const displayDollars = typeof displayFare === "number" ? formatMoney(displayFare) : null;

        const baseFareCents = getBaseFareCents(b);
        const tipCents = getStoredTipCents(b);
        const finalTotalLabel = getFinalTotalLabel(b);

        const distanceLabel =
          typeof b.distanceMiles === "number" && b.distanceMiles > 0 ? `${b.distanceMiles.toFixed(2)} miles` : null;

        const readOnly = isChatReadOnly(b);
        const paymentLabel = getDisplayPaymentLabel(b);
        const { preservedCashAccounting, refundedAfterDispute } = getFallbackRefundState(b);

        const openReceipt = () => {
          if (!b.bookingId) return;
          window.open(`/receipt/${encodeURIComponent(b.bookingId)}`, "_blank");
        };

        const goToTrip = () => {
          router.push(`/rider/trips/${encodeURIComponent(b.rideId)}`);
        };

        const requestBusy = requestCompleteBusyRideId === b.rideId;
        const requestSent = Boolean(requestCompleteSentByRideId?.[b.rideId]);

        return (
          <li
            key={b.id}
            style={{
              border: "1px solid #e5e7eb",
              borderRadius: 12,
              padding: 14,
              marginBottom: 12,
              background: isCancelled ? "#fef2f2" : "#ffffff",
              opacity: isCancelled ? 0.85 : 1,
              boxShadow: isInRoute ? "0 10px 22px rgba(15,23,42,0.05)" : "none",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontWeight: 700,
                    marginBottom: 3,
                    whiteSpace: "nowrap",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    fontSize: 16,
                  }}
                >
                  {b.originCity} → {b.destinationCity}
                </div>

                <div style={{ fontSize: 13, color: "#4b5563" }}>
                  Scheduled: {scheduledLabel ?? "—"}
                  {startedLabel && ` • Started: ${startedLabel}`}
                  {distanceLabel && ` • ${distanceLabel}`}
                  {displayDollars && ` • $${displayDollars}`}
                </div>

                <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>
                  Booking: {b.status} · Ride: {b.rideStatus}
                  {b.isRideOnly && " (request pending)"}
                </div>

                {b.driverName && <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>Driver: {b.driverName}</div>}

                <PaymentBadge booking={b} />

                {preservedCashAccounting && (
                  <div style={{ marginTop: 4, fontSize: 12, color: "#166534", fontWeight: 600 }}>
                    Fallback card was refunded. Ride remains cash-preserved.
                  </div>
                )}

                {!preservedCashAccounting && refundedAfterDispute && (
                  <div style={{ marginTop: 4, fontSize: 12, color: "#0f766e", fontWeight: 600 }}>
                    Refund recorded after dispute.
                  </div>
                )}

                {isInRoute && (
                  <div style={{ marginTop: 12 }}>
                    <RiderTripMeter
                      status={toRiderMeterStatus(b.rideStatus)}
                      rideId={b.rideId}
                      paymentType={b.paymentType ?? null}
                      cashDiscountBps={b.cashDiscountBps ?? null}
                      driverName={b.driverName}
                      onRequestCompleteTrip={
                        onRequestCompleteTrip ? () => onRequestCompleteTrip(b.rideId) : undefined
                      }
                      requestBusy={requestBusy}
                      requestSent={requestSent}
                    />
                  </div>
                )}

                {isCancelled && (
                  <div
                    style={{
                      display: "inline-block",
                      marginTop: 4,
                      padding: "2px 8px",
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 600,
                      backgroundColor: "#fee2e2",
                      color: "#b91c1c",
                    }}
                  >
                    Cancelled
                  </div>
                )}
              </div>

              <div
                style={{
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "center",
                  alignItems: "flex-end",
                  gap: 6,
                  minWidth: allowChat || showActions ? 220 : 0,
                }}
              >
                <button
                  type="button"
                  onClick={goToTrip}
                  style={{
                    padding: "6px 12px",
                    borderRadius: 999,
                    border: "1px solid #d1d5db",
                    background: "#ffffff",
                    fontSize: 13,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  Trip
                </button>

                {isCompleted && hasRealBooking && (
                  <button
                    type="button"
                    onClick={openReceipt}
                    style={{
                      padding: "6px 12px",
                      borderRadius: 999,
                      border: "1px solid #d1d5db",
                      background: "#ffffff",
                      fontSize: 13,
                      cursor: "pointer",
                      whiteSpace: "nowrap",
                    }}
                  >
                    Receipt
                  </button>
                )}

                {allowChat && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!canChat || !onOpenChat || !b.conversationId) return;
                      onOpenChat(b.conversationId, readOnly);
                    }}
                    disabled={!canChat}
                    style={{
                      padding: "6px 12px",
                      borderRadius: 999,
                      border: canChat ? "1px solid #d1d5db" : "1px solid #e5e7eb",
                      background: canChat ? "#ffffff" : "#f9fafb",
                      fontSize: 13,
                      color: canChat ? "#111827" : "#9ca3af",
                      cursor: canChat ? "pointer" : "not-allowed",
                      whiteSpace: "nowrap",
                      display: "flex",
                      alignItems: "center",
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        display: "inline-block",
                        width: 6,
                        height: 6,
                        borderRadius: "999px",
                        backgroundColor: canChat ? "#22c55e" : "#d1d5db",
                      }}
                    />
                    {canChat
                      ? unread > 0
                        ? `Chat (${unread} new)`
                        : readOnly
                        ? "Chat (read-only)"
                        : "Chat"
                      : "Chat not started"}
                  </button>
                )}

                {showActions && !isCancelled && (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {canCancelRiderRide(b) && onCancel && (
                      <button
                        type="button"
                        onClick={() => onCancel(cancelKey)}
                        disabled={busy}
                        style={{
                          padding: "4px 10px",
                          borderRadius: 999,
                          border: "1px solid #fecaca",
                          background: "#fef2f2",
                          fontSize: 12,
                          cursor: busy ? "not-allowed" : "pointer",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {busy ? "Working..." : "Cancel"}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onComplete && hasRealBooking && onComplete(b.bookingId!)}
                      disabled={!hasRealBooking || busy}
                      style={{
                        padding: "4px 10px",
                        borderRadius: 999,
                        border: "1px solid #bbf7d0",
                        background: hasRealBooking ? "#ecfdf5" : "#f9fafb",
                        fontSize: 12,
                        cursor: !hasRealBooking || busy ? "not-allowed" : "pointer",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {busy ? "Working..." : "Complete"}
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => onToggleExpand && onToggleExpand(b.id)}
                  style={{
                    marginTop: 2,
                    padding: "4px 10px",
                    borderRadius: 999,
                    border: "none",
                    background: "#f3f4f6",
                    fontSize: 12,
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  {isExpanded ? "Hide details" : "Details"}
                </button>
              </div>
            </div>

            {isExpanded && (
              <div
                style={{
                  marginTop: 10,
                  paddingTop: 8,
                  borderTop: "1px solid #e5e7eb",
                  fontSize: 13,
                  color: "#4b5563",
                }}
              >
                <div>
                  <strong>Ride ID:</strong> {b.rideId}
                </div>
                <div>
                  <strong>Booking ID:</strong> {b.bookingId ?? "Not booked yet"}
                </div>
                {b.driverPublicId && (
                  <div>
                    <strong>Driver public ID:</strong> {b.driverPublicId}
                  </div>
                )}
                <div>
                  <strong>Status:</strong> {b.status} / {b.rideStatus}
                </div>
                <div>
                  <strong>Scheduled time:</strong> {scheduledLabel ?? "—"}
                </div>
                {startedLabel && (
                  <div>
                    <strong>Trip started:</strong> {startedLabel}
                  </div>
                )}
                {completedLabel && (
                  <div>
                    <strong>Trip completed:</strong> {completedLabel}
                  </div>
                )}

                <div>
                  <strong>Payment:</strong> {paymentLabel}
                </div>

                {isCompleted && (
                  <div
                    style={{
                      marginTop: 10,
                      padding: 10,
                      borderRadius: 10,
                      border: "1px solid #e5e7eb",
                      background: "#f9fafb",
                    }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, fontSize: 12 }}>
                      {b.distanceMiles != null && (
                        <span>
                          <strong>Distance:</strong> {b.distanceMiles.toFixed(2)} mi
                        </span>
                      )}

                      {typeof baseFareCents === "number" && (
                        <span>
                          <strong>Ride fare:</strong> ${formatMoney(baseFareCents)}
                        </span>
                      )}

                      {tipCents > 0 && (
                        <span>
                          <strong>Tip:</strong> ${formatMoney(tipCents)}
                          {typeof b.tipPercent === "number" ? ` (${b.tipPercent}%)` : ""}
                        </span>
                      )}

                      {preservedCashAccounting ? (
                        <>
                          <span>
                            <strong>Card refund:</strong> -${formatMoney(normalizeCents(b.refundAmountCents))}
                          </span>
                          <span>
                            <strong>Net card result:</strong> $0.00
                          </span>
                        </>
                      ) : typeof getEffectiveFareCents(b) === "number" ? (
                        <span>
                          <strong>{finalTotalLabel}:</strong> ${formatMoney(getEffectiveFareCents(b)!)}
                        </span>
                      ) : null}

                      {b.passengerCount != null && (
                        <span>
                          <strong>Passengers:</strong> {b.passengerCount}
                        </span>
                      )}
                    </div>

                    {onResendReceipt && hasRealBooking && (
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
                        <button
                          type="button"
                          onClick={() => b.bookingId && onResendReceipt(b.bookingId)}
                          disabled={receiptBusy}
                          style={{
                            padding: "6px 12px",
                            borderRadius: 999,
                            border: "1px solid #0f766e",
                            background: "#0d9488",
                            color: "#ffffff",
                            fontSize: 12,
                            cursor: receiptBusy ? "not-allowed" : "pointer",
                          }}
                        >
                          {receiptBusy ? "Sending..." : "Resend receipt"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ChatOverlay(props: { conversationId: string; readOnly: boolean; onClose: () => void }) {
  const { conversationId, readOnly, onClose } = props;

  const params = new URLSearchParams();
  if (readOnly) params.set("readonly", "1");
  const qs = params.toString();
  const src = qs ? `/chat/${conversationId}?${qs}` : `/chat/${conversationId}`;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(15, 23, 42, 0.55)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 50,
      }}
    >
      <div
        style={{
          width: "min(900px, 100%)",
          height: "min(650px, 100%)",
          background: "#fff",
          borderRadius: 16,
          boxShadow: "0 20px 35px rgba(15,23,42,0.35), 0 0 0 1px rgba(148,163,184,0.15)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "10px 14px",
            borderBottom: "1px solid #e5e7eb",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            fontSize: 14,
          }}
        >
          <span style={{ fontWeight: 600 }}>Chat with driver {readOnly ? "(read-only)" : ""}</span>
          <button
            type="button"
            onClick={onClose}
            style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 18, lineHeight: 1 }}
            aria-label="Close chat"
          >
            ×
          </button>
        </div>

        <iframe src={src} style={{ border: "none", width: "100%", height: "100%" }} title="Chat" />
      </div>
    </div>
  );
}