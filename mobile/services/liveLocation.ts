
 // mobile/services/liveLocation.ts

import * as Location from "expo-location";

import { apiRequest } from "./api";
import { getAuthToken } from "./auth";

type UpdateResponse = {
  ok: boolean;
  rideId?: string;
  source?: "RIDER";
  recordedAt?: string;
  error?: string;
};

let subscription: Location.LocationSubscription | null = null;
let activeRideId: string | null = null;

let generation = 0;
let starting = false;
let sending = false;
let lastSentAt = 0;

const MIN_SEND_INTERVAL_MS = 5000;

export function stopRiderLiveLocation(): void {
  generation += 1;
  activeRideId = null;
  starting = false;

  subscription?.remove();
  subscription = null;

  // Requests already sent cannot be recalled.
  // The backend rejects rider GPS updates after
  // the ride enters IN_ROUTE or ends.
}

export async function startRiderLiveLocation(
  rideId: string
): Promise<void> {
  const normalizedRideId = rideId.trim();

  if (!normalizedRideId) return;

  if (
    activeRideId === normalizedRideId &&
    (subscription || starting)
  ) {
    return;
  }

  stopRiderLiveLocation();

  const myGeneration = generation;
  activeRideId = normalizedRideId;
  starting = true;

  try {
    const existing =
      await Location.getForegroundPermissionsAsync();

    const permission = existing.granted
      ? existing
      : await Location.requestForegroundPermissionsAsync();

    if (
      !permission.granted ||
      generation !== myGeneration
    ) {
      return;
    }

    const locationServicesEnabled =
      await Location.hasServicesEnabledAsync();

    if (
      !locationServicesEnabled ||
      generation !== myGeneration
    ) {
      return;
    }

    const watch = await Location.watchPositionAsync(
      {
        accuracy: Location.Accuracy.Balanced,
        timeInterval: MIN_SEND_INTERVAL_MS,
        distanceInterval: 10,
      },
      (position) => {
        if (
          generation !== myGeneration ||
          activeRideId !== normalizedRideId
        ) {
          return;
        }

        if (
          sending ||
          Date.now() - lastSentAt < MIN_SEND_INTERVAL_MS
        ) {
          return;
        }

        const {
          latitude,
          longitude,
          accuracy,
          heading,
          speed,
        } = position.coords;

        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude)
        ) {
          return;
        }

        sending = true;
        lastSentAt = Date.now();

        void (async () => {
          try {
            const token = await getAuthToken();

            if (
              !token ||
              generation !== myGeneration
            ) {
              return;
            }

            await apiRequest<UpdateResponse>(
              "/api/mobile/location/update",
              {
                method: "POST",
                token,
                body: {
                  rideId: normalizedRideId,
                  source: "RIDER",
                  latitude,
                  longitude,
                  accuracyMeters:
                    accuracy != null &&
                    Number.isFinite(accuracy) &&
                    accuracy >= 0
                      ? accuracy
                      : null,
                  headingDegrees:
                    heading != null &&
                    Number.isFinite(heading) &&
                    heading >= 0 &&
                    heading <= 360
                      ? heading
                      : null,
                  speedMetersSec:
                    speed != null &&
                    Number.isFinite(speed) &&
                    speed >= 0
                      ? speed
                      : null,
                },
              }
            );
          } catch (error) {
            console.warn(
              "[rider GPS] Location update failed:",
              error
            );
          } finally {
            sending = false;
          }
        })();
      }
    );

    if (generation !== myGeneration) {
      watch.remove();
      return;
    }

    subscription = watch;
  } catch (error) {
    console.warn(
      "[rider GPS] Unable to start location tracking:",
      error
    );
  } finally {
    if (generation === myGeneration) {
      starting = false;
    }
  }
}
