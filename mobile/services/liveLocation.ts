import * as Location from "expo-location";
import { AppState, Platform } from "react-native";
import { apiRequest } from "./api";
import { getAuthToken } from "./auth";

type VehicleFix = { latitude: number; longitude: number; accuracy: number | null; at: number };
type VehicleListener = (rideId: string, fix: VehicleFix) => void;
const listeners = new Set<VehicleListener>();
export function onVehicleFix(listener: VehicleListener) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

type Source = "RIDER" | "VEHICLE";
type UpdateResponse = { ok: boolean; error?: string };
const SEND_INTERVAL_MS = 5000;
const REFRESH_INTERVAL_MS = 10000;
const MAX_FIX_AGE_MS = 15000;

// Each publisher owns its requests and timers. A stopped session cannot
// submit a new request after a permission prompt or GPS acquisition finishes.
function createPublisher(source: Source) {
  type Session = {
    rideId: string;
    watch: Location.LocationSubscription | null;
    timer: ReturnType<typeof setInterval> | null;
    sending: boolean;
    acquiring: boolean;
    lastSentAt: number;
    lastWarningAt: number;
  };
  let session: Session | null = null;

  function stop(): void {
    const previous = session;
    session = null;
    previous?.watch?.remove();
    if (previous?.timer) clearInterval(previous.timer);
    // Backend ride-status checks reject any already submitted late updates.
  }

  async function start(rawRideId: string): Promise<void> {
    const rideId = rawRideId.trim();
    if (!rideId) return;
    if (session?.rideId === rideId) return;
    stop();
    const current: Session = {
      rideId, watch: null, timer: null, sending: false,
      acquiring: false, lastSentAt: 0, lastWarningAt: 0,
    };
    session = current;
    const isCurrent = () => session === current;
    const isForeground = () => AppState.currentState === "active";
    function warn(error: unknown) {
      if (!isCurrent() || Date.now() - current.lastWarningAt < 60000) return;
      current.lastWarningAt = Date.now();
      console.warn(`[${source} GPS]`, error);
    }

    async function send(position: Location.LocationObject): Promise<void> {
      if (!isCurrent() || !isForeground()) return;
      const age = Date.now() - position.timestamp;
      const { latitude, longitude, accuracy, heading, speed } = position.coords;
      if (!Number.isFinite(age) || age < -5000 || age > MAX_FIX_AGE_MS ||
          !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180) return;
      // Local camera updates do not wait for the server round trip.
      if (source === "VEHICLE" && (accuracy == null || (accuracy >= 0 && accuracy <= 100))) {
        listeners.forEach(fn => fn(rideId, { latitude, longitude, accuracy: accuracy ?? null, at: position.timestamp }));
      }
      if (current.sending || Date.now() - current.lastSentAt < SEND_INTERVAL_MS) return;
      current.sending = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const token = await getAuthToken();
        if (!isCurrent()) return;
        if (!token) { stop(); return; }
        if (!isForeground() || Date.now() - position.timestamp > MAX_FIX_AGE_MS) return;
        const result = await apiRequest<UpdateResponse>("/api/mobile/location/update", {
          method: "POST", token, signal: controller.signal,
          body: {
            rideId, source, latitude, longitude, nativeGps: Platform.OS === "ios" || Platform.OS === "android",
            accuracyMeters: accuracy != null && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
            headingDegrees: heading != null && Number.isFinite(heading) && heading >= 0 && heading <= 360 ? heading : null,
            speedMetersSec: speed != null && Number.isFinite(speed) && speed >= 0 ? speed : null,
          },
        });
        if (!result.ok) throw new Error(result.error || "Location update failed.");
        current.lastSentAt = Date.now();
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof Error && /location sharing has stopped/i.test(error.message)) {
          stop();
        } else warn(error);
      } finally { clearTimeout(timeout); current.sending = false; }
    }

    async function acquireFreshPosition(): Promise<void> {
      if (!isCurrent() || !isForeground() || current.acquiring) return;
      current.acquiring = true;
      try {
        // Obtain a new fix, including while stationary. Never renew a cached
        // coordinate's server timestamp just to hide a stale GPS signal.
        const position = await Location.getCurrentPositionAsync({
          accuracy: source === "VEHICLE" ? Location.Accuracy.High : Location.Accuracy.Balanced,
        });
        await send(position);
      } catch (error) { warn(error); }
      finally { current.acquiring = false; }
    }

    try {
      const existing = await Location.getForegroundPermissionsAsync();
      if (!isCurrent()) return;
      const permission = existing.granted ? existing : await Location.requestForegroundPermissionsAsync();
      if (!isCurrent()) return;
      if (!permission.granted) { warn("Location permission is required for trip sharing."); stop(); return; }
      const enabled = await Location.hasServicesEnabledAsync();
      if (!isCurrent()) return;
      if (!enabled) { warn("Location services are disabled."); stop(); return; }
      current.timer = setInterval(() => { void acquireFreshPosition(); }, REFRESH_INTERVAL_MS);
      void acquireFreshPosition();
      try {
        const watch = await Location.watchPositionAsync({
          accuracy: source === "VEHICLE" ? Location.Accuracy.High : Location.Accuracy.Balanced,
          timeInterval: SEND_INTERVAL_MS,
          distanceInterval: 0,
        }, position => { void send(position); });
        if (!isCurrent()) { watch.remove(); return; }
        current.watch = watch;
      } catch (error) {
        // Periodic fresh acquisition remains available if watch setup fails.
        warn(error);
      }
    } catch (error) {
      warn(error);
      if (isCurrent()) stop();
    }
  }
  return { start, stop };
}

const riderPublisher = createPublisher("RIDER");
const vehiclePublisher = createPublisher("VEHICLE");
export const startRiderLiveLocation = riderPublisher.start;
export const stopRiderLiveLocation = riderPublisher.stop;
export const startVehicleLiveLocation = vehiclePublisher.start;
export const stopVehicleLiveLocation = vehiclePublisher.stop;
