// Called under the Ride row lock. IDs coordinate authorized clients only.
export type PreviousFix = {
  gpsPublisher: string | null; gpsBrowser: string | null; gpsInTrip: boolean;
  accuracyMeters?: number | null; speedMetersSec?: number | null;
  nativeGps: boolean; latitude: number; longitude: number; recordedAt: Date;
};
export function allowVehicleFix(old: PreviousFix | undefined, next: {
  publisher: string; nativeGps: boolean; claim: boolean; inTrip: boolean;
  latitude: number; longitude: number; recordedAt: Date;
}) {
  const age = old ? next.recordedAt.getTime() - old.recordedAt.getTime() : Infinity;
  if (age < 0) return false;
  const same = old?.gpsPublisher === next.publisher && old.nativeGps === next.nativeGps;
  // A past fallback selection cannot revive a laptop during a phone outage.
  if (old?.nativeGps && !next.nativeGps && (!next.claim || age < 90000)) return false;
  if (old?.nativeGps && !same && age < 25000) return false;
  if (!next.nativeGps && !next.claim && old?.gpsBrowser !== next.publisher) {
    // Unselected portals may report a pickup only until another device takes over.
    if (next.inTrip || old?.nativeGps || (old?.gpsPublisher && !same)) return false;
  }
  if (old && age < 30000 && (old.gpsInTrip || (same && !next.claim))) {
    const rad = Math.PI / 180;
    const a = Math.sin((next.latitude-old.latitude)*rad/2)**2 +
      Math.cos(old.latitude*rad)*Math.cos(next.latitude*rad)*
      Math.sin((next.longitude-old.longitude)*rad/2)**2;
    const meters = 12742000 * Math.asin(Math.sqrt(Math.min(1,a)));
    if (meters > 120 + age * 0.055) return false;
  }
  return true;
}
