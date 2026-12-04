"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useSession } from "next-auth/react";

type RiderBookingLite = {
  rideId: string;
  bookingId: string | null;
  isRideOnly: boolean;
  rideStatus: string;
  status: string;
  departureTime: string;
};

type RiderBookingsResponse =
  | { ok: true; bookings: RiderBookingLite[] }
  | { ok: false; error: string };

function isActiveTrip(booking: RiderBookingLite): boolean {
  if (
    !booking.rideId ||
    (booking.rideStatus !== "ACCEPTED" && booking.rideStatus !== "IN_ROUTE")
  ) {
    return false;
  }

  if (booking.isRideOnly) return true;

  return (
    Boolean(booking.bookingId) &&
    booking.status !== "COMPLETED" &&
    booking.status !== "DECLINED" &&
    booking.status !== "CANCELLED" &&
    booking.status !== "EXPIRED"
  );
}

function departureTimeInMs(value: string): number {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : Number.MAX_SAFE_INTEGER;
}

export default function RiderActiveTripRedirect() {
  const router = useRouter();
  const pathname = usePathname();
  const { data: session, status } = useSession();
  const user = session?.user as { id?: string; role?: string } | undefined;
  const riderId = user?.role === "RIDER" ? user.id : undefined;

  const previousRideStatuses = useRef(new Map<string, string>());

  useEffect(() => {
    previousRideStatuses.current.clear();
  }, [riderId]);

  useEffect(() => {
    if (status !== "authenticated" || !riderId || window.self !== window.top ||window.opener) return;

    const controller = new AbortController();
    let checking = false;

    async function checkForRedirect() {
      if (checking || controller.signal.aborted) return;
      checking = true;

      try {
        const response = await fetch("/api/rider/bookings", {
          cache: "no-store",
          signal: controller.signal,
        });

        if (!response.ok) return;

        const data = (await response.json()) as RiderBookingsResponse;
        if (!data.ok || controller.signal.aborted) return;

        const activeTrips = data.bookings.filter(isActiveTrip);
        const previousStatuses = previousRideStatuses.current;

        const candidates = activeTrips.filter((trip) => {
          const previousStatus = previousStatuses.get(trip.rideId);
          return (
            previousStatus === undefined ||
            (previousStatus === "ACCEPTED" && trip.rideStatus === "IN_ROUTE")
          );
        });

        previousRideStatuses.current = new Map(
          activeTrips.map((trip) => [trip.rideId, trip.rideStatus])
        );

        candidates.sort((a, b) => {
          if (a.rideStatus !== b.rideStatus) {
            return a.rideStatus === "IN_ROUTE" ? -1 : 1;
          }

          return (
            departureTimeInMs(a.departureTime) -
            departureTimeInMs(b.departureTime)
          );
        });

        const trip = candidates[0];
        if (!trip) return;

        const targetPath = `/rider/trips/${encodeURIComponent(trip.rideId)}`;
        if (pathname !== targetPath) {
          router.push(targetPath);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error("RiderActiveTripRedirect error:", error);
        }
      } finally {
        checking = false;
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void checkForRedirect();
      }
    }

    void checkForRedirect();
    const interval = window.setInterval(checkForRedirect, 5000);
    window.addEventListener("focus", checkForRedirect);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", checkForRedirect);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [status, riderId, router, pathname]);

  return null;
}