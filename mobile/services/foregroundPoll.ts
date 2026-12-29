import { AppState } from "react-native";

// Only for display reads. Never use this for GPS publication or meter updates.
export function foregroundPoll(read: () => Promise<unknown>, ms: number) {
  let active = AppState.currentState === "active" || AppState.currentState == null;
  let stopped = false;
  let pending = false;
  let again = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function run() {
    if (stopped || !active) return;
    if (pending) {
      again = true;
      return;
    }
    pending = true;
    try {
      await read();
    } catch {
      // The screen owns its error UI. Retry on the next visible cycle.
    } finally {
      pending = false;
      if (!stopped && active) {
        timer = setTimeout(run, again ? 0 : ms);
      }
      again = false;
    }
  }
  const subscription = AppState.addEventListener("change", state => {
    if (active === (state === "active")) return;
    active = state === "active";
    clearTimeout(timer);
    if (active) void run();
  });
  void run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    subscription.remove();
  };
}
