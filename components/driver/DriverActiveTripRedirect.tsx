"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { usePathname, useRouter } from "next/navigation";

type Activity =
  | { ok: true; activeRide: { rideId: string; status: string; conversationId?: string | null } | null }
  | { ok: false; error: string };

export default function DriverActiveTripRedirect() {
  const { data: session, status } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  const handled = useRef(new Set<string>());
  pathRef.current = pathname;
  const user = session?.user as { id?: string; role?: unknown } | undefined;
  const userId = user?.id;
  const role = user?.role;

  useEffect(() => {
    handled.current.clear();
    if (status !== "authenticated" || !userId || role !== "DRIVER") return;
    // Embedded chat and receipt windows keep their own navigation.
    if (window.self !== window.top || window.opener) return;
    let disposed = false;
    let pending = false;
    const controller = new AbortController();
    async function check() {
      if (disposed || pending || document.visibilityState === "hidden") return;
      const current = (pathRef.current ?? "/").replace(/\/+$/, "") || "/";
      if (!["/", "/driver", "/driver/dashboard", "/driver/portal"].includes(current)
          && !current.startsWith("/driver/rides/")) return;
      pending = true;
      try {
        const response = await fetch("/api/driver/activity", {
          credentials: "same-origin", cache: "no-store", signal: controller.signal,
        });
        if (!response.ok) return;
        const data = await response.json() as Activity;
        if (disposed || !data.ok) return;
        const ride = data.activeRide;
        if (!ride || (ride.status !== "ACCEPTED" && ride.status !== "IN_ROUTE")) return;
        const path = (pathRef.current ?? "/").replace(/\/+$/, "") || "/";
        // Only trip/home surfaces participate. Account, chat, and receipts stay open.
        const eligible = path === "/" || path === "/driver" || path === "/driver/dashboard"
          || path === "/driver/portal" || (ride.status === "IN_ROUTE" && path.startsWith("/driver/rides/"));
        if (!eligible) return;
        const params = new URLSearchParams(window.location.search);
        if (params.has("conversationId") || params.get("autoOpenChat") === "1") return;
        const key = `${ride.rideId}:${ride.status}`;
        if (handled.current.has(key)) return;
        handled.current.add(key);
        // The portal contains the authoritative active trip meter.
        if (path !== "/driver/portal") router.replace("/driver/portal");
      } catch {
        // Keep the current page and retry on the next check.
      } finally { pending = false; }
    }
    void check();
    const interval = window.setInterval(() => { void check(); }, 3000);
    const onFocus = () => { void check(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      disposed = true;
      controller.abort();
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [status, userId, role, router]);
  return null;
}
