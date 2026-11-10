
 // mobile/app/rider/_layout.tsx

import { Stack, usePathname, useRouter } from "expo-router";
import { useEffect, useRef } from "react";

import { apiRequest } from "../../services/api";
import { getAuthToken } from "../../services/auth";

import {
  startRiderLiveLocation,
  stopRiderLiveLocation,
} from "../../services/liveLocation";

type RiderActivity = {
  rideId: string;
  bookingId: string | null;
  bookingStatus: string;
  rideStatus: string;
  conversationId: string | null;
  departureTime: string;
  tripStartedAt: string | null;
};

type RiderActivityResponse =
  | {
      ok: true;
      activeRide: RiderActivity | null;
    }
  | {
      ok: false;
      error: string;
    };

type ChatNotification = {
  conversationId: string;
  rideId: string | null;
  rideStatus: string | null;
  unreadCount: number;
  latestMessageId: string | null;
  latestMessageCreatedAt: string | null;
  latestMessageSenderId: string | null;
  senderType: "RIDER" | "DRIVER" | "UNKNOWN";
};

type ChatNotificationsResponse =
  | {
      ok: true;
      totalUnread: number;
      notifications: ChatNotification[];
    }
  | {
      ok: false;
      error: string;
    };

export default function RiderLayout() {
  const router = useRouter();
  const pathname = usePathname();

  const seenRideStateRef =
    useRef<Map<string, string>>(new Map());

  const seenMessageRef =
    useRef<Set<string>>(new Set());

  const busyRef = useRef(false);

  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  useEffect(() => {
    let cancelled = false;

    async function checkRiderActivity() {
      if (busyRef.current) return;

      busyRef.current = true;

      try {
        const token = await getAuthToken();

        if (!token || cancelled) {
          if (!token) {
            stopRiderLiveLocation();
          }
          return;
        }

        const [activityResult, notificationsResult] =
          await Promise.all([
            apiRequest<RiderActivityResponse>(
              "/api/mobile/rider/activity",
              { token }
            ),
            apiRequest<ChatNotificationsResponse>(
              "/api/mobile/rider/chat-notifications",
              { token }
            ),
          ]);

        if (cancelled) return;

        const currentPathname = pathnameRef.current;

        const isTripScreen =
          currentPathname.startsWith("/rider/trip/");

        const isChatScreen =
          currentPathname.startsWith("/rider/chat/");

        const isReceiptScreen =
          currentPathname.startsWith("/rider/receipt/");

        const canAutoNavigate =
          !isTripScreen &&
          !isChatScreen &&
          !isReceiptScreen;

        // Manage rider GPS independently of navigation.
        if (activityResult.ok) {
          const activeRide = activityResult.activeRide;

          if (
            activeRide?.rideStatus === "ACCEPTED" &&
            !activeRide.tripStartedAt
          ) {
            void startRiderLiveLocation(
              activeRide.rideId
            );
          } else {
            stopRiderLiveLocation();
          }
        }

        // Highest priority: unread driver messages.
        if (
          canAutoNavigate &&
          notificationsResult.ok
        ) {
          const unreadDriverMessage =
            notificationsResult.notifications.find(
              (item) =>
                item.rideId &&
                (item.rideStatus === "ACCEPTED" ||
                  item.rideStatus === "IN_ROUTE") &&
                item.unreadCount > 0 &&
                item.senderType === "DRIVER" &&
                item.latestMessageId &&
                !seenMessageRef.current.has(
                  item.latestMessageId
                )
            );

          if (
            unreadDriverMessage?.rideId &&
            unreadDriverMessage.latestMessageId
          ) {
            seenMessageRef.current.add(
              unreadDriverMessage.latestMessageId
            );

            router.replace(
              `/rider/trip/${encodeURIComponent(
                unreadDriverMessage.rideId
              )}`
            );

            return;
          }
        }

        if (!activityResult.ok) {
          return;
        }

        const activeRide = activityResult.activeRide;

        if (!activeRide) {
          return;
        }

        const currentState =
          `${activeRide.bookingStatus}:${activeRide.rideStatus}`;

        const previousState =
          seenRideStateRef.current.get(
            activeRide.rideId
          );

        // First time observing an active ride.
        if (!previousState) {
          seenRideStateRef.current.set(
            activeRide.rideId,
            currentState
          );

          if (canAutoNavigate) {
            router.replace(
              `/rider/trip/${encodeURIComponent(
                activeRide.rideId
              )}`
            );
          }

          return;
        }

        // Redirect when ride state changes.
        if (previousState !== currentState) {
          seenRideStateRef.current.set(
            activeRide.rideId,
            currentState
          );

          if (canAutoNavigate) {
            router.replace(
              `/rider/trip/${encodeURIComponent(
                activeRide.rideId
              )}`
            );
          }
        }
      } catch {
        // GPS and activity errors must not block
        // the rider's normal navigation.
      } finally {
        busyRef.current = false;
      }
    }

    void checkRiderActivity();

    const intervalId = setInterval(() => {
      void checkRiderActivity();
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(intervalId);
      stopRiderLiveLocation();
    };
  }, [router]);

  return (
    <Stack
      screenOptions={{
        headerShown: false,
      }}
    />
  );
}
