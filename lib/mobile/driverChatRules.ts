//lib/mobile/driverChatRules.ts

export const MAX_DRIVER_CHAT_LENGTH = 2000;

export function driverMayReadChat(userId: string, driverId: string | null, role: unknown): boolean {
  return Boolean(userId) && role === "DRIVER" && userId === driverId;
}

export function driverMaySendChat(userId: string, driverId: string | null, role: unknown, rideStatus: string): boolean {
  return driverMayReadChat(userId, driverId, role) && rideStatus === "ACCEPTED";
}

export function normalizeDriverMessage(body: unknown): string | null {
  if (typeof body !== "string") return null;
  const text = body.trim();
  return text.length > 0 && text.length <= MAX_DRIVER_CHAT_LENGTH ? text : null;
}
