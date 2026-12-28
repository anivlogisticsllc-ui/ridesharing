
const EARTH_RADIUS_METERS = 6371008.8;
const METERS_PER_MILE = 1609.344;

export type MeterGpsPoint = {
  latitude: number;
  longitude: number;
  accuracyMeters?: number | null;
  recordedAt: Date | string;
  speedMetersSec?: number | null;
  previousLive?: MeterGpsPoint | null;
};

export type GpsDistanceResult = {
  distanceMiles: number;
  accepted: boolean;
  holdAnchor?: boolean;
  reason:
    | "INITIAL_POINT"
    | "MOVEMENT"
    | "STATIONARY"
    | "INVALID_COORDINATES"
    | "INVALID_TIMESTAMP"
    | "OUT_OF_ORDER"
    | "LOW_ACCURACY"
    | "GPS_JUMP";
};

// Initial accuracy and speed thresholds.
// These can be adjusted after real-world testing.
const MAX_ACCURACY_METERS = 100;
const MAX_REASONABLE_SPEED_MPS = 55;
const MIN_MOVEMENT_METERS = 10;

function validCoordinates(point: MeterGpsPoint): boolean {
  return (
    Number.isFinite(point.latitude) &&
    Number.isFinite(point.longitude) &&
    point.latitude >= -90 &&
    point.latitude <= 90 &&
    point.longitude >= -180 &&
    point.longitude <= 180
  );
}

function radians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

export function haversineMeters(
  latitude1: number,
  longitude1: number,
  latitude2: number,
  longitude2: number
): number {
  const latDelta = radians(latitude2 - latitude1);
  const lngDelta = radians(longitude2 - longitude1);

  const a =
    Math.sin(latDelta / 2) ** 2 +
    Math.cos(radians(latitude1)) *
      Math.cos(radians(latitude2)) *
      Math.sin(lngDelta / 2) ** 2;

  return (
    2 *
    EARTH_RADIUS_METERS *
    Math.asin(Math.sqrt(Math.min(1, a)))
  );
}

export function calculateGpsDistance(
  previous: MeterGpsPoint | null,
  current: MeterGpsPoint
): GpsDistanceResult {
  if (
    !validCoordinates(current) ||
    (previous !== null && !validCoordinates(previous))
  ) {
    return {
      distanceMiles: 0,
      accepted: false,
      reason: "INVALID_COORDINATES",
    };
  }

  const currentTime = new Date(current.recordedAt).getTime();

  if (!Number.isFinite(currentTime)) {
    return {
      distanceMiles: 0,
      accepted: false,
      reason: "INVALID_TIMESTAMP",
    };
  }

  if (
    current.accuracyMeters != null &&
    (!Number.isFinite(current.accuracyMeters) ||
      current.accuracyMeters > MAX_ACCURACY_METERS ||
      current.accuracyMeters < 0)
  ) {
    return {
      distanceMiles: 0,
      accepted: false,
      reason: "LOW_ACCURACY",
    };
  }

  if (!previous) {
    return {
      distanceMiles: 0,
      accepted: true,
      reason: "INITIAL_POINT",
    };
  }

  const previousTime = new Date(previous.recordedAt).getTime();

  if (!Number.isFinite(previousTime)) {
    return {
      distanceMiles: 0,
      accepted: false,
      reason: "INVALID_TIMESTAMP",
    };
  }

  const elapsedSeconds = (currentTime - previousTime) / 1000;

  if (elapsedSeconds <= 0) {
    return {
      distanceMiles: 0,
      accepted: false,
      reason: "OUT_OF_ORDER",
    };
  }

  const distanceMeters = haversineMeters(
    previous.latitude,
    previous.longitude,
    current.latitude,
    current.longitude
  );

  // Keep a billing anchor across short steps. Live map points remain independent.
  // New sessions and gaps never connect two unrelated positions for a charge.
  const last = current.previousLive === undefined ? previous : current.previousLive;
  const gap = last ? (currentTime - new Date(last.recordedAt).getTime()) / 1000 : Infinity;
  const stationary = (holdAnchor = false): GpsDistanceResult => ({
    distanceMiles: 0, accepted: true, reason: "STATIONARY", holdAnchor,
  });
  if (!last || !(gap > 0 && gap <= 25) || elapsedSeconds > 60) return stationary();
  const accuracy = Math.max(current.accuracyMeters ?? 100, last.accuracyMeters ?? current.accuracyMeters ?? 100);
  if (accuracy > 35) return stationary();
  const speed = current.speedMetersSec;
  const priorSpeed = last.speedMetersSec;
  const moving = (speed ?? 0) >= 0.5;
  const wasMoving = (priorSpeed ?? 0) >= 0.5;
  if (speed != null && !moving && !wasMoving) return stationary();
  const step = haversineMeters(last.latitude,last.longitude,current.latitude,current.longitude);
  if (step > gap * MAX_REASONABLE_SPEED_MPS + accuracy) return stationary();
  if (moving && wasMoving) {
    // Reject location spikes inconsistent with both reported speeds.
    if (step > Math.max(speed ?? 0,priorSpeed ?? 0) * gap * 2 + accuracy + 5) return stationary();
    if (distanceMeters < Math.max(4,accuracy * 0.8)) return stationary(true);
  } else {
    // Without two speed observations, require a second, forward-moving leg.
    const first = haversineMeters(previous.latitude,previous.longitude,last.latitude,last.longitude);
    const minimum = Math.max(MIN_MOVEMENT_METERS,accuracy * 1.5);
    if (distanceMeters < minimum || first < 2 || step < 2) return stationary(true);
    if (distanceMeters < (first + step) * 0.85) return stationary();
  }

  const speedMetersPerSecond = distanceMeters / elapsedSeconds;

  if (speedMetersPerSecond > MAX_REASONABLE_SPEED_MPS) {
    return {
      distanceMiles: 0,
      accepted: false,
      reason: "GPS_JUMP",
    };
  }

  return {
    distanceMiles: distanceMeters / METERS_PER_MILE,
    accepted: true,
    reason: "MOVEMENT",
  };
}
