// A ride lifecycle timestamp is authoritative. A legacy notification is
// usable only for a cancelled ride and its recorded assigned driver.
export function resolveRideCancelledAt(ride: {
  status: string;
  cancelledAt: Date | null;
  driverId: string | null;
  notifications: ReadonlyArray<{ userId: string; createdAt: Date }>;
}): string | null {
  if (ride.status !== "CANCELLED") return null;
  if (ride.cancelledAt) return ride.cancelledAt.toISOString();
  if (!ride.driverId) return null;
  const event = ride.notifications.find((n) => n.userId === ride.driverId);
  return event?.createdAt.toISOString() ?? null;
}
