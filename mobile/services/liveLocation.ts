import * as Location from "expo-location";
import { AppState, Platform } from "react-native";
import { apiRequest } from "./api";
import { getAuthToken } from "./auth";

type VehicleFix = { speed?: number | null; heading?: number | null; latitude: number; longitude: number; accuracy: number | null; at: number };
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
// A per-runtime identifier coordinates signed-in clients. It is not an auth token.
export const vehiclePublisherId = "expo_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2);
let requested: {trip:string; until:number} | undefined;
export function chooseExpoBrowser(trip: string) {
  if (Platform.OS === "web") requested = {trip,until:Date.now()+60000};
}
type UpdateResponse = { ok: boolean; ignored?: boolean; selectedBrowser?: boolean; error?: string };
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
    cleanup?: () => void;
    upload?: AbortController;
    sending: boolean;
    acquiring: boolean;
    lastSentAt: number;
    lastWarningAt: number;
  };
  let session: Session | null = null;
  let previousFix: { rideId: string; at: number } | null = null;
  let nativeReadRide = "";

  function stop(): void {
    const previous = session;
    session = null;
    previous?.cleanup?.();
    previous?.upload?.abort();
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

    let latestFix = previousFix?.rideId === rideId ? previousFix.at : 0;
    let lastSignal = Date.now();
    // Run a standard-accuracy request alongside a continuous high-accuracy
    // watch. Both must pass the same freshness and accuracy checks.
    let tryBalanced = true;
    let readDeadline: ReturnType<typeof setTimeout> | undefined;
    let readSequence = 0;

    // Recreate the subscription on resume, or if both watch and polling go silent.
    // The old session's callbacks become inert before the replacement starts.
    function armRecovery() {
      if (source !== "VEHICLE") return;
      const restart = () => {
        if (!isCurrent() || !isForeground()) return;
        stop();
        void start(rideId, notify);
      };
      const subscription = AppState.addEventListener("change", state => {
        if (state === "active") restart();
      });
      const web = Platform.OS === "web" ? globalThis as unknown as {
        addEventListener?: (name: string, fn: () => void) => void;
        removeEventListener?: (name: string, fn: () => void) => void;
      } : null;
      web?.addEventListener?.("online", restart);
      current.cleanup = () => {
        subscription.remove();
        web?.removeEventListener?.("online", restart);
        clearTimeout(readDeadline);
      };
    }

    function poll(read: () => void) {
      lastSignal = Date.now();
      current.timer = setInterval(() => {
        if (!isCurrent() || !isForeground()) return;
        if (source === "VEHICLE" && Date.now() - lastSignal >= 30000) {
          report("No GPS response. Restarting vehicle location.");
          stop();
          void start(rideId, notify);
          return;
        }
        read();
      }, source === "VEHICLE" && Platform.OS === "web" ? 5000 : REFRESH_INTERVAL_MS);
      read();
    }

    async function send(position: BrowserPoint): Promise<void> {
      if (!isCurrent() || !isForeground()) return;
      const age = Date.now() - position.timestamp;
      const { latitude, longitude, accuracy, heading, speed } = position.coords;
      if (!Number.isFinite(age) || age < -5000 || age > MAX_FIX_AGE_MS ||
          !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
          !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
        if (Date.now() - latestFix < MAX_FIX_AGE_MS) return;
        report("The location reading is stale or invalid. Waiting for a fresh position.");
        return;
      }
      if (source === "VEHICLE") {
        if (position.timestamp <= latestFix) return;
        if (accuracy == null || !Number.isFinite(accuracy) || accuracy < 0 || accuracy > 100) {
          if (Date.now() - latestFix >= MAX_FIX_AGE_MS)
            report("Waiting for vehicle GPS accurate to 100 m or better. Retrying automatically.");
          return;
        }
        latestFix = position.timestamp;
        previousFix = { rideId, at: latestFix };
        lastSignal = Date.now();
        tryBalanced = false;
      }
      const precise = accuracy == null || (accuracy >= 0 && accuracy <= 100);
      if (!precise) report("Location accuracy is worse than 100 m. Try a device with precise GPS.");
      // Local camera updates do not wait for the server round trip.
      if (source === "VEHICLE" && precise) {
        listeners.forEach(fn => fn(rideId, { speed, heading, latitude, longitude, accuracy: accuracy ?? null, at: position.timestamp }));
      }
      if (current.sending || Date.now() - current.lastSentAt < SEND_INTERVAL_MS) return;
      current.sending = true;
      const controller = new AbortController();
      current.upload = controller;
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const token = await getAuthToken();
        if (!isCurrent()) return;
        if (!token) { report("Sign in again to share vehicle GPS."); stop(); return; }
        if (!isForeground() || Date.now() - position.timestamp > MAX_FIX_AGE_MS) return;
        const selection = source === "VEHICLE" && requested?.trip === rideId && requested.until>Date.now() ? requested : undefined;
        const result = await apiRequest<UpdateResponse>("/api/mobile/location/update", {
          method: "POST", token, signal: controller.signal,
          body: {
            fixAt: position.timestamp, publisher: source==="VEHICLE" ? vehiclePublisherId : undefined, claim:!!selection,
            rideId, source, latitude, longitude, nativeGps: Platform.OS === "ios" || Platform.OS === "android",
            accuracyMeters: accuracy != null && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
            headingDegrees: heading != null && Number.isFinite(heading) && heading >= 0 && heading <= 360 ? heading : null,
            speedMetersSec: speed != null && Number.isFinite(speed) && speed >= 0 ? speed : null,
          },
        });
        if (!isCurrent()) return;
        if (!result.ok) throw new Error(result.error || "Location update failed.");
        if (selection && selection===requested && (!result.ignored || result.selectedBrowser)) requested=undefined;
        if (source==="VEHICLE" && result.ignored) {
          report("GPS update skipped. Checking the active device and position.");
          current.lastSentAt=Date.now();
          return;
        }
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
      } finally { clearTimeout(timeout); current.upload = undefined; current.sending = false; }
    }

    async function acquireFreshPosition(): Promise<void> {
      if (!isCurrent() || !isForeground() || current.acquiring) return;
      // Expo one-shot requests have no cancellation handle. Keep at most
      // one outstanding while replacement watches recover independently.
      if (source === "VEHICLE" && nativeReadRide === rideId) return;
      if (source === "VEHICLE") nativeReadRide = rideId;
      current.acquiring = true;
      try {
        // Obtain a new fix, including while stationary. Never renew a cached
        // coordinate's server timestamp just to hide a stale GPS signal.
        const position = await Location.getCurrentPositionAsync({
          accuracy: source === "VEHICLE" ? Location.Accuracy.High : Location.Accuracy.Balanced,
        });
        await send(position);
      } catch (error) { warn(error); }
      finally {
        current.acquiring = false;
        if (nativeReadRide === rideId) nativeReadRide = "";
      }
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
        const opts = { enableHighAccuracy: true, maximumAge: 0, timeout: 25000 };
        const fail = ({code}: {code: number}) => {
          if (!isCurrent()) return;
          if (code === 1) {
            report("Location blocked. Allow location for this site and browser, then tap Retry GPS.");
            stop();
          } else if (Date.now() - Math.max(latestFix, current.lastSentAt) >= MAX_FIX_AGE_MS) {
            report(code === 3 ? "GPS timed out. Retrying automatically."
              : "Position unavailable. Check device location services. Retrying automatically.");
          }
        };
        const read = () => {
          if (!isCurrent() || !isForeground() || current.acquiring) return;
          current.acquiring = true;
          const sequence = ++readSequence;
          const finish = () => {
            if (!isCurrent() || sequence !== readSequence) return false;
            ++readSequence;
            clearTimeout(readDeadline);
            current.acquiring = false;
            return true;
          };
          const failed = (error: {code: number}) => {
            if (!finish()) return;
            if (Date.now() - latestFix >= MAX_FIX_AGE_MS) tryBalanced = true;
            fail(error);
          };
          // Some browsers suspend the geolocation timeout. Release the poll
          // independently and ignore a delayed callback from that request.
          readDeadline = setTimeout(() => failed({code: 3}), 4800);
          try {
            geo.getCurrentPosition(point => {
              if (!finish()) return;
              tryBalanced = false;
              void send(point);
            }, failed, { ...opts, timeout: 4500, enableHighAccuracy: !tryBalanced });
          } catch { failed({code: 2}); }
        };
        armRecovery();
        poll(read);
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
      armRecovery();
      poll(() => { void acquireFreshPosition(); });
      try {
        const watch = await Location.watchPositionAsync({
          accuracy: source === "VEHICLE" ? Location.Accuracy.High : Location.Accuracy.Balanced,
          timeInterval: source === "VEHICLE" ? 1500 : SEND_INTERVAL_MS,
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
