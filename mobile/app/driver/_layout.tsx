//mobile/app/driver/_layout.tsx

import { DriverMenu } from "../../components/RideMenu";
import { Stack, usePathname, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "../../components/DisplaySize";
import { isDriverBookingInProgress } from "../../services/driverBookingFlow";
import { apiRequest } from "../../services/api";
import { getAuthToken } from "../../services/auth";

type DriverActivityResponse =
  | { ok: true; activeRide: { rideId: string; status: string } | null }
  | { ok: false; error: string };

export default function DriverLayout() {
  const router = useRouter();
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const handled = useRef(new Set<string>());
  const tokenRef = useRef<string | null>(null);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null);
  pathnameRef.current = pathname;

  useEffect(() => {
    let cancelled = false;
    let pending = false;
    let failures = 0;
    async function checkActiveRide() {
      if (cancelled || pending || isDriverBookingInProgress()) return;
      pending = true;
      try {
        const token = await getAuthToken();
        if (cancelled) return;
        if (token !== tokenRef.current) {
          handled.current.clear();
          tokenRef.current = token;
        }
        if (!token) {
          failures = 0;
          setConnectionMessage(null);
          return;
        }
        const response = await apiRequest<DriverActivityResponse>("/api/mobile/driver/activity", { token });
        if (cancelled) return;
        if (!response.ok) throw new Error(response.error);
        failures = 0;
        setConnectionMessage(null);
        if (isDriverBookingInProgress()) return;
        const ride = response.activeRide;
        if (!ride || (ride.status !== "ACCEPTED" && ride.status !== "IN_ROUTE")) return;
        const key = `${ride.rideId}:${ride.status}`;
        if (handled.current.has(key)) return;
        const currentPath = pathnameRef.current.replace(/\/+$/, "");
        const protectedScreen = currentPath === "/driver/chat" || currentPath.startsWith("/driver/chat/")
          || currentPath === "/driver/receipt" || currentPath.startsWith("/driver/receipt/");
        if (protectedScreen) return;
        const targetPath = `/driver/trip/${encodeURIComponent(ride.rideId)}`;
        handled.current.add(key);
        if (currentPath !== targetPath) router.replace(targetPath);
      } catch (error) {
        if (!cancelled) {
          failures += 1;
          if (failures >= 2) setConnectionMessage("Trip updates interrupted. Retrying connection.");
          // Report the first failure without opening Expo's error overlay on every retry.
          if (failures === 1) console.warn("Driver activity refresh failed; retrying:", error);
        }
      } finally { pending = false; }
    }
    void checkActiveRide();
    const interval = setInterval(() => { void checkActiveRide(); }, 3000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [router]);

  return (
    <View style={{ flex: 1 }}>
      {connectionMessage ? <View accessibilityLiveRegion="polite" style={{ padding: 10, backgroundColor: "#fffbeb", borderBottomWidth: 1, borderColor: "#fde68a" }}>
        <Text style={{ color: "#92400e", fontSize: 12 }}>{connectionMessage}</Text>
      </View> : null}
      {pathname.replace(/\/+$/, "")!=="/driver" && !pathname.startsWith("/driver/trip/") && <DriverMenu />}
      <Stack screenOptions={{ headerShown: false }} />
    </View>
  );
}
