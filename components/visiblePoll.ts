// Use only for read-only UI refreshes. Trip tracking has its own lifecycle.
export function visiblePoll(
  read: () => Promise<unknown>,
  delay: number | (() => number),
  immediate = true
) {
  let stopped = false;
  let running = false;
  let repeat = false;
  let timer: number | undefined;
  function schedule() {
    window.clearTimeout(timer);
    if (!stopped && !document.hidden) {
      timer = window.setTimeout(refresh, typeof delay === "number" ? delay : delay());
    }
  }
  async function refresh() {
    window.clearTimeout(timer);
    if (stopped || document.hidden) return;
    if (running) {
      repeat = true;
      return;
    }
    running = true;
    try {
      await read();
    } catch (error) {
      if (!stopped) console.error("UI refresh failed", error);
    } finally {
      running = false;
      if (repeat) {
        repeat = false;
        void refresh();
      } else schedule();
    }
  }
  function visibility() {
    if (document.hidden) {
      repeat = false;
      window.clearTimeout(timer);
    } else void refresh();
  }
  document.addEventListener("visibilitychange", visibility);
  if (immediate) void refresh();
  else schedule();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", visibility);
  };
}
