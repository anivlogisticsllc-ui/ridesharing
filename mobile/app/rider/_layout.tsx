// mobile/app/rider/_layout.tsx

import { RiderMenu, type RideAlert } from "../../components/RideMenu";
import { Stack, usePathname, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";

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
  | { ok: true; activeRide: RiderActivity | null }
  | { ok: false; error: string };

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
  | { ok: false; error: string };

export default function RiderLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const [alerts,setAlerts] = useState<RideAlert[]>([]);

  const seenRideStateRef = useRef(new Map<string, string>());
  const seenMessageRef = useRef(new Set<string>());
  const pathnameRef = useRef(pathname);

  pathnameRef.current = pathname;

  useEffect(() => {
    let cancelled = false;
    let busy = false;

    async function checkRiderActivity() {
      if (cancelled || busy) return;
      busy = true;

      try {
        const token = await getAuthToken();
        if (cancelled) return;

        if (!token) {
          stopRiderLiveLocation();
          setAlerts([]);
          seenRideStateRef.current.clear();
          seenMessageRef.current.clear();
          return;
        }

        const [activityRequest, notificationsRequest] =
          await Promise.allSettled([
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

        const activityResult =
          activityRequest.status === "fulfilled"
            ? activityRequest.value
            : null;

        const notificationsResult =
          notificationsRequest.status === "fulfilled"
            ? notificationsRequest.value
            : null;

        if (notificationsResult?.ok) {
          setAlerts(notificationsResult.notifications.flatMap(item =>
            item.rideId && item.unreadCount > 0 && item.senderType === "DRIVER"
              ? [{rideId:item.rideId,count:item.unreadCount,label:"Driver message"}] : []
          ));
        }

        const activeRide =
          activityResult?.ok ? activityResult.activeRide : null;

        // Rider GPS runs before meter start and stops afterward.
        if (activityResult?.ok) {
          if (
            activeRide?.rideStatus === "ACCEPTED" &&
            !activeRide.tripStartedAt
          ) {
            void startRiderLiveLocation(activeRide.rideId);
          } else {
            stopRiderLiveLocation();
          }
        }

        const currentPath = pathnameRef.current.replace(/\/+$/, "");

        const navigationProtected =
          currentPath === "/rider/chat" ||
          currentPath.startsWith("/rider/chat/") ||
          currentPath === "/rider/receipt" ||
          currentPath.startsWith("/rider/receipt/");

        if (navigationProtected) return;

        const hasActiveRide =
          activeRide &&
          (activeRide.rideStatus === "ACCEPTED" ||
            activeRide.rideStatus === "IN_ROUTE");

        // Acceptance and meter start each trigger navigation.
        if (hasActiveRide) {
          const targetPath =
            `/rider/trip/${encodeURIComponent(activeRide.rideId)}`;

          const currentState =
            `${activeRide.bookingStatus}:${activeRide.rideStatus}`;

          const previousState =
            seenRideStateRef.current.get(activeRide.rideId);

          if (previousState !== currentState) {
            seenRideStateRef.current.set(
              activeRide.rideId,
              currentState
            );

            if (currentPath !== targetPath) {
              router.replace(targetPath);
            }

            return;
          }
        }

        // Preserve navigation triggered by a new driver message.
        if (notificationsResult?.ok) {
          const message = notificationsResult.notifications.find(
            (item) =>
              item.rideId &&
              (item.rideStatus === "ACCEPTED" ||
                item.rideStatus === "IN_ROUTE") &&
              item.unreadCount > 0 &&
              item.senderType === "DRIVER" &&
              item.latestMessageId &&
              !seenMessageRef.current.has(item.latestMessageId)
          );

          if (message?.rideId && message.latestMessageId) {
            seenMessageRef.current.add(message.latestMessageId);

            const targetPath =
              `/rider/trip/${encodeURIComponent(message.rideId)}`;

            if (currentPath !== targetPath) {
              router.replace(targetPath);
            }
          }
        }
      } catch (error) {
        if (!cancelled) {
          console.error("Failed to check rider activity:", error);
        }
      } finally {
        busy = false;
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

  const page = pathname.replace(/\/+$/, "");
  return <>
    {["/rider", "/rider/request", "/rider/bookings"].includes(page) && <RiderMenu alerts={alerts} />}
    <Stack screenOptions={{ headerShown: false }} />
  </>;
}