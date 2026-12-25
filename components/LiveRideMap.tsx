"use client";

import { useEffect, useRef, useState } from "react";
import { RoutePreview, type Stops } from "./driver/RoutePreview";
import "mapbox-gl/dist/mapbox-gl.css";

type Point = {
  latitude: number;
  longitude: number;
  recordedAt: string;
  source: "RIDER" | "VEHICLE";
};
type Props = { routeStops?:Stops; rideId: string; phase: string; viewer: "driver" | "rider" };
const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim();

export function LiveRideMap(props: Props) {
  if (!props.rideId || !["ACCEPTED", "IN_ROUTE"].includes(props.phase)) return null;
  return <Tracking key={props.rideId + props.phase + props.viewer} {...props} />;
}

function Tracking({ rideId, phase, viewer, routeStops }: Props) {
  const [map,setMap] = useState<import("mapbox-gl").Map|null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [notice, setNotice] = useState("Checking GPS…");
  const [sharing, setSharing] = useState("");
  const [pickup, setPickup] = useState(false);
  const [retry, setRetry] = useState(0);
  const showRider = viewer === "driver" && phase === "ACCEPTED";

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function refresh() {
      const request = new AbortController();
      const abort = () => request.abort();
      signal.addEventListener("abort", abort);
      const timeout = window.setTimeout(abort, 12000);
      try {
        const response = await fetch("/api/mobile/location/live?rideId=" + encodeURIComponent(rideId), {
          cache: "no-store", credentials: "same-origin", signal: request.signal,
        });
        if (!response.ok) throw new Error("GPS request failed (" + response.status + ").");
        const data = await response.json();
        if (signal.aborted) return;
        if (!data.ok) throw new Error("Unable to read location.");
        setPickup(data.trackingActive && data.rideStatus === "ACCEPTED" && phase === "ACCEPTED" && viewer === "rider");
        const fresh = data.locations?.[0];
        const current: Point | undefined = fresh ?? data.lastKnownLocations?.[0];
        const active = data.trackingActive && data.rideStatus === phase;
        const valid = active && current && current.source === (showRider ? "RIDER" : "VEHICLE")
          && Number.isFinite(current.latitude) && Number.isFinite(current.longitude)
          && Math.abs(current.latitude) <= 90 && Math.abs(current.longitude) <= 180;
        setPoint(valid && current ? current : null);
        setNotice(!active ? "Trip status changed. Waiting for portal refresh." :
          !valid ? "Waiting for a fresh GPS position…" : fresh ? "" : "Last known position. Waiting for live GPS…");
        if (!data.trackingActive) return;
      } catch (error) {
        if (signal.aborted) return;
        setPoint(null);
        setPickup(false);
        setNotice(error instanceof Error ? error.message : "GPS unavailable.");
      } finally {
        window.clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
      }
      if (!signal.aborted) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [rideId, phase, viewer, showRider, retry]);

  useEffect(() => {
    if (!pickup) return;
    if (!navigator.geolocation) {
      setSharing("Location is unavailable in this browser.");
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    function locate() {
      navigator.geolocation.getCurrentPosition(async ({ coords }) => {
        if (signal.aborted) return;
        try {
          const result = await fetch("/api/mobile/location/update", {
            method: "POST", credentials: "same-origin", signal,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rideId, source: "RIDER", latitude: coords.latitude,
              longitude: coords.longitude, accuracyMeters: coords.accuracy }),
          });
          if (signal.aborted) return;
          if ([401, 403, 404, 409].includes(result.status)) {
            setSharing("Pickup sharing stopped. Refresh your trip.");
            return;
          }
          setSharing(result.ok ? "Sharing your pickup location with your assigned driver." : "Pickup update failed. Retrying…");
        } catch {
          if (signal.aborted) return;
          setSharing("Pickup update failed. Retrying…");
        }
        timer = window.setTimeout(locate, 8000);
      }, error => {
        if (signal.aborted) return;
        if (error.code === 1) {
          setSharing("Allow location access and retry to share your pickup position.");
          return;
        }
        setSharing("Waiting for your pickup position…");
        timer = window.setTimeout(locate, 8000);
      }, { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 });
    }
    setSharing("Requesting your location for pickup…");
    locate();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [pickup, rideId, retry]);

  return (
    <section className="my-4 rounded-xl border bg-white p-3 text-sm" aria-label="Trip location">
      <div className="flex items-center justify-between">
        <strong>{showRider ? "Rider pickup location" : "Vehicle location"}</strong>
        <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Retry GPS</button>
      </div>
      {pickup && <p>{sharing}</p>}
      {notice && <p role="status">{notice}</p>}
      {point && <StreetMap key={retry} point={point} onReady={setMap} />}
      {viewer==="driver" && routeStops && <RoutePreview rideId={rideId} stops={routeStops} pickup={showRider} map={point?map:null} />}
    </section>
  );
}

function StreetMap({ point,onReady }: { point: Point; onReady:(m:import("mapbox-gl").Map|null)=>void }) {
  const container = useRef<HTMLDivElement>(null);
  const latest = useRef(point);
  const move = useRef<((p: Point) => void) | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    latest.current = point;
    move.current?.(point);
  }, [point]);
  useEffect(() => {
    if (!token?.startsWith("pk.")) {
      setError("Web map unavailable. Check the public Mapbox token.");
      return;
    }
    let disposed = false;
    let map: import("mapbox-gl").Map | undefined;
    const failed = () => {
      if (!disposed) setError("Map unavailable. Check connectivity, Mapbox access and browser graphics support.");
    };
    void import("mapbox-gl").then(({ default: gl }) => {
      if (disposed || !container.current) return;
      const instance = new gl.Map({
        container: container.current, accessToken: token,
        style: "mapbox://styles/mapbox/streets-v12", zoom: 15,
        center: [latest.current.longitude, latest.current.latitude],
      });
      map = instance;
      instance.on("error", failed);
      instance.on("load", () => { if (!disposed) {setError("");onReady(instance);} });
      instance.addControl(new gl.NavigationControl());
      const marker = new gl.Marker({ color: "#2563eb" })
        .setLngLat([latest.current.longitude, latest.current.latitude]).addTo(instance);
      move.current = p => {
        marker.setLngLat([p.longitude, p.latitude]);
        if (!instance.isStyleLoaded() && !instance.loaded()) return;
        if (!instance.getLayer("hdriven-directions")) instance.setCenter([p.longitude, p.latitude]);
      };
    }).catch(failed);
    return () => { disposed = true; move.current = null; onReady(null); map?.remove(); };
  }, [onReady]);
  return <>
    <p>Last GPS update {new Date(point.recordedAt).toLocaleTimeString()}</p>
    {error && <p role="status">{error}</p>}
    <div ref={container} className="mt-2 overflow-hidden rounded-lg" style={{ height: error ? 0 : 280 }} />
  </>;
}
