//mobile/services/driverBookingFlow.ts

// Prevent the activity observer from redirecting between booking success
// and navigation to the trip's preset chat popup.
let pendingBookings = 0;
export function beginDriverBooking(): () => void {
  pendingBookings += 1;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    pendingBookings = Math.max(0, pendingBookings - 1);
  };
}
export function isDriverBookingInProgress() {
  return pendingBookings > 0;
}
