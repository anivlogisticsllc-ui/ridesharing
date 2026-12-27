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

type DriverNotice = (message: string | null) => void;
type BrowserPoint = Pick<Location.LocationObject, "timestamp"> & {
  coords: Pick<Location.LocationObject["coords"], "latitude" | "longitude" | "accuracy" | "heading" | "speed">;
};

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

  async function start(rawRideId: string, notify?: DriverNotice): Promise<void> {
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
    function report(message: string | null) {
      if (isCurrent()) notify?.(message);
    }
    function warn(error: unknown) {
      if (!isCurrent() || Date.now() - current.lastWarningAt < 60000) return;
      current.lastWarningAt = Date.now();
      console.warn(`[${source} GPS]`, error);
    }

    async function send(position: BrowserPoint): Promise<void> {
      if (!isCurrent() || !isForeground()) return;
      const age = Date.now() - position.timestamp;
      const { latitude, longitude, accuracy, heading, speed } = position.coords;
      if (!Number.isFinite(age) || age < -5000 || age > MAX_FIX_AGE_MS ||
          !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
        report("The location reading is stale or invalid. Waiting for a fresh position.");
        return;
      }
      const precise = accuracy == null || (accuracy >= 0 && accuracy <= 100);
      if (!precise) report("Location accuracy is worse than 100 m. Try a device with precise GPS.");
      // Local camera updates do not wait for the server round trip.
      if (source === "VEHICLE" && precise) {
        listeners.forEach(fn => fn(rideId, { latitude, longitude, accuracy: accuracy ?? null, at: position.timestamp }));
      }
      if (current.sending || Date.now() - current.lastSentAt < SEND_INTERVAL_MS) return;
      current.sending = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const token = await getAuthToken();
        if (!isCurrent()) return;
        if (!token) { report("Sign in again to share vehicle GPS."); stop(); return; }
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
        if (precise) report(null);
        current.lastSentAt = Date.now();
      } catch (error) {
        if (!isCurrent()) return;
        if (error instanceof Error && /location sharing has stopped/i.test(error.message)) {
          report("The server stopped location sharing. Check the trip status.");
          stop();
        } else {
          report("Could not share vehicle GPS with HDRIVEN. Check your connection. Retrying.");
          warn(error);
        }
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
      // Browser requests need a timeout and an error callback. A stationary
      // watch may emit only once, so also request a fresh reading periodically.
      if (Platform.OS === "web" && source === "VEHICLE") {
        type Read = (ok: (point: BrowserPoint) => void, fail: (e: { code: number }) => void,
          options: { enableHighAccuracy: boolean; maximumAge: number; timeout: number }) => void;
        const geo = (globalThis as unknown as { navigator?: { geolocation?: {
          getCurrentPosition: Read; watchPosition: (...args: Parameters<Read>) => number;
          clearWatch: (id: number) => void;
        } } }).navigator?.geolocation;
        if (!geo) {
          report("Browser location unavailable. Use HTTPS or localhost and allow location access.");
          stop();
          return;
        }
        const opts = { enableHighAccuracy: true, maximumAge: 0, timeout: 9000 };
        const fail = ({code}: {code: number}) => {
          if (!isCurrent()) return;
          if (code === 1) {
            report("Location blocked. Allow location for this site and browser, then tap Retry GPS.");
            stop();
          } else if (Date.now() - current.lastSentAt >= MAX_FIX_AGE_MS) {
            report(code === 3 ? "GPS timed out. Retrying automatically."
              : "Position unavailable. Check device location services. Retrying automatically.");
          }
        };
        const read = () => {
          if (!isCurrent() || !isForeground() || current.acquiring) return;
          current.acquiring = true;
          try {
            geo.getCurrentPosition(point => {
              current.acquiring = false;
              void send(point);
            }, error => { current.acquiring = false; fail(error); }, opts);
          } catch { current.acquiring = false; fail({code: 2}); }
        };
        current.timer = setInterval(read, REFRESH_INTERVAL_MS);
        read();
        if (!isCurrent()) return;
        try {
          const id = geo.watchPosition(point => { void send(point); }, fail, opts);
          if (isCurrent()) current.watch = { remove: () => geo.clearWatch(id) };
          else geo.clearWatch(id);
        } catch (error) { warn(error); }
        return;
      }
      const existing = await Location.getForegroundPermissionsAsync();
      if (!isCurrent()) return;
      const permission = existing.granted ? existing : await Location.requestForegroundPermissionsAsync();
      if (!isCurrent()) return;
      if (!permission.granted) { report("Allow location in device settings, then tap Retry GPS."); warn("Location permission is required for trip sharing."); stop(); return; }
      const enabled = await Location.hasServicesEnabledAsync();
      if (!isCurrent()) return;
      if (!enabled) { report("Enable device location services, then tap Retry GPS."); warn("Location services are disabled."); stop(); return; }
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
      report("GPS could not start. Check location settings and tap Retry GPS.");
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
