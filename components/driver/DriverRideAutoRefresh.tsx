"use client";

import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";

export default function DriverRideAutoRefresh({ enabled, intervalMs = 3000 }: { enabled: boolean; intervalMs?: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  useEffect(() => {
    if (!enabled) return;
    function refresh() {
      if (document.visibilityState === "hidden" || pending) return;
      startTransition(() => { router.refresh(); });
    }
    const timer = window.setInterval(refresh, intervalMs);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [enabled, intervalMs, pending, router]);
  return null;
}
