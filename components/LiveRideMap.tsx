"use client";

import { useEffect, useRef, useState } from "react";
import { pinElement, selectBrowser } from "./driver/vehicleBrowser";
import { RoutePreview, type Stops } from "./driver/RoutePreview";
import "mapbox-gl/dist/mapbox-gl.css";

type SharedRoute = {
  points: [number,number][]; distance: number; duration: number;
  updated: number; revision: string; expires: number;
};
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
  const [sharedRoute, setSharedRoute] = useState<SharedRoute | null>(null);
  useEffect(() => {
    if (!sharedRoute) return;
    const timer = setTimeout(() => setSharedRoute(null), Math.max(0,sharedRoute.expires-Date.now()));
    return () => clearTimeout(timer);
  }, [sharedRoute]);
  const [nativeActive,setNativeActive] = useState(false);
  const [map,setMap] = useState<import("mapbox-gl").Map|null>(null);
  const [remote, setPoint] = useState<Point | null>(null);
  const [local,setLocal] = useState<Point|null>(null);
  useEffect(() => {
    if (viewer !== "driver" || phase !== "IN_ROUTE" || nativeActive) { setLocal(null); return; }
    let timer: number;
    function receive(event: Event) {
      const fix = (event as CustomEvent).detail;
      if (fix?.rideId !== rideId || Date.now()-fix.at > 15000) return;
      setLocal({source:"VEHICLE",latitude:fix.latitude,longitude:fix.longitude,recordedAt:new Date(fix.at).toISOString()});
      clearTimeout(timer);
      timer = window.setTimeout(()=>setLocal(null),Math.max(0,fix.at+15000-Date.now()));
    }
    window.addEventListener("hdriven:route-fix",receive);
    return () => { clearTimeout(timer); window.removeEventListener("hdriven:route-fix",receive); };
  },[rideId,viewer,phase,nativeActive]);
  const point = nativeActive ? remote : local ?? remote;
  const [notice, setNotice] = useState("Checking GPS…");
  const [sharing, setSharing] = useState("");
  const [pickup, setPickup] = useState(false);
  const [retry, setRetry] = useState(0);
  const showRider = viewer === "driver" && phase === "ACCEPTED";

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let revision = "";
    let expires = 0;
    let expiry: number | undefined;
    async function refresh() {
      const request = new AbortController();
      const abort = () => request.abort();
      signal.addEventListener("abort", abort);
      const timeout = window.setTimeout(abort, 12000);
      try {
        const response = await fetch("/api/mobile/location/live?rideId=" + encodeURIComponent(rideId) + "&revision=" + encodeURIComponent(revision), {
          cache: "no-store", credentials: "same-origin", signal: request.signal,
        });
        if (signal.aborted) return;
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          expires = 0;
          window.clearTimeout(expiry);
          setSharedRoute(null);
          revision = "";
        }
        if (!response.ok) throw new Error("GPS request failed (" + response.status + ").");
        const data = await response.json();
        if (signal.aborted) return;
        if (!data.ok) throw new Error("Unable to read location.");
        setPickup(data.trackingActive && data.rideStatus === "ACCEPTED" && phase === "ACCEPTED" && viewer === "rider");
        const fresh = data.locations?.[0];
        const current: Point | undefined = fresh ?? data.lastKnownLocations?.[0];
        const active = data.trackingActive && data.rideStatus === phase;
        setNativeActive(active && phase === "IN_ROUTE" && data.nativeGps === true);
        if (phase === "IN_ROUTE" && (viewer === "rider" || data.nativeGps)) {
          if (!active || data.route === null) { revision = ""; setSharedRoute(null); }
          else if (data.route?.revision) { revision = data.route.revision; setSharedRoute(data.route); }
        }
        const valid = active && current && current.source === (showRider ? "RIDER" : "VEHICLE")
          && Number.isFinite(current.latitude) && Number.isFinite(current.longitude)
          && Math.abs(current.latitude) <= 90 && Math.abs(current.longitude) <= 180;
        window.clearTimeout(expiry);
        expires = valid && current ? Date.parse(current.recordedAt) + 120000 : 0;
        setPoint(valid && current ? current : null);
        if (expires > 0) {
          expiry = window.setTimeout(() => {
            setPoint(null);
            setNotice("Waiting for fresh GPS.");
          }, Math.max(0, Math.min(120000, expires - Date.now())));
        }
        setNotice(!active ? "Trip status changed. Waiting for portal refresh." :
          !valid ? "Waiting for a fresh GPS position…" : fresh ? "" : "Last known position. Waiting for live GPS…");
        if (!data.trackingActive) return;
      } catch (error) {
        if (signal.aborted) return;
        if (expires > Date.now()) {
          setNotice("Connection interrupted. Showing last known position.");
        } else {
          setPoint(null);
          setNotice(error instanceof Error ? error.message : "GPS unavailable.");
        }
        setPickup(false);
      } finally {
        window.clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
      }
      if (!signal.aborted) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
    };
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
    let revision = "";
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
    <section className="my-4 select-none rounded-xl border bg-white p-3 text-sm" aria-label="Trip location">
      <div className="flex items-center justify-between">
        <strong>{showRider ? "Rider pickup location" : "Vehicle location"}</strong>
        <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Retry GPS</button>
      </div>
      {viewer==="driver" && <button type="button" className="my-1 underline" onClick={()=>{
        selectBrowser(rideId);
        setNotice("Requesting GPS from this device. Fresh app GPS has priority.");
      }}>Use this browser for vehicle GPS</button>}
      {pickup && <p>{sharing}</p>}
      {notice && <p role="status">{notice}</p>}
      {point && <StreetMap key={retry} driving={viewer==="driver" && phase==="IN_ROUTE"} point={point} onReady={setMap} />}
      {(viewer === "rider" || nativeActive) && phase === "IN_ROUTE" && (sharedRoute
        ? <RiderRoute route={sharedRoute} map={point ? map : null} point={point} />
        : <p className="mt-2 text-xs">Waiting for the driver’s route…</p>)}
      {viewer==="driver" && phase==="IN_ROUTE" && !nativeActive && map && point && <div className="flex gap-3 py-2">
        <button type="button" className="rounded-lg border px-4 py-2" onClick={()=>{
          overview.delete(map); map.stop().jumpTo({center:[point.longitude,point.latitude],zoom:17});
        }}>Center</button>
        <button type="button" className="rounded-lg border px-4 py-2" onClick={()=>{
          overview.add(map); window.dispatchEvent(new CustomEvent("hdriven:overview",{detail:rideId}));
        }}>Overview</button>
      </div>}
      {viewer==="driver" && !nativeActive && routeStops && <RoutePreview rideId={rideId} stops={routeStops} pickup={showRider} map={point?map:null} />}
    </section>
  );
}

function StreetMap({ point,onReady,driving }: { driving:boolean; point: Point; onReady:(m:import("mapbox-gl").Map|null)=>void }) {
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
        style: "mapbox://styles/mapbox/streets-v12", zoom: driving ? 17 : 15,
        center: [latest.current.longitude, latest.current.latitude],
      });
      map = instance;
      if (driving) {
        container.current.scrollIntoView({block:"start"});
        instance.on("dragstart",()=>{overview.add(instance);});
      }
      instance.on("error", failed);
      instance.on("load", () => { if (!disposed) {setError("");onReady(instance);} });
      instance.addControl(new gl.NavigationControl());
      const marker = new gl.Marker({ element:pinElement(latest.current.source==="RIDER") })
        .setLngLat([latest.current.longitude, latest.current.latitude]).addTo(instance);
      move.current = p => {
        marker.setLngLat([p.longitude, p.latitude]);
        if (!driving && !instance.isStyleLoaded() && !instance.loaded()) return;
        if (!overview.has(instance) && (driving || !instance.getLayer("hdriven-directions"))) instance.setCenter([p.longitude, p.latitude]);
      };
    }).catch(failed);
    return () => { disposed = true; move.current = null; onReady(null); map?.remove(); };
  }, [onReady,driving]);
  return <>
    <p>Last GPS update {new Date(point.recordedAt).toLocaleTimeString()}</p>
    {error && <p role="status">{error}</p>}
    <div ref={container} className="mt-2 overflow-hidden rounded-lg" style={{ height: driving ? "65dvh" : 280 }} />
  </>;
}

const overview = new WeakSet<import("mapbox-gl").Map>();
function RiderRoute({route,map,point}: {route:SharedRoute;map:import("mapbox-gl").Map|null;point:Point|null}) {
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    if (!map) return;
    const id = "shared-vehicle-route";
    let disposed = false;
    let pin: import("mapbox-gl").Marker | undefined;
    setFailed(false);
    try {
      map.addSource(id,{type:"geojson",data:{type:"Feature",properties:{},
        geometry:{type:"LineString",coordinates:route.points}}});
      map.addLayer({id,type:"line",source:id,paint:{"line-color":"#4f46e5","line-width":5}});
      void import("mapbox-gl").then(({default:gl}) => {
        if (!disposed) pin = new gl.Marker({color:"#dc2626"}).setLngLat(route.points[route.points.length-1]).addTo(map);
      }).catch(() => { if (!disposed) setFailed(true); });
    } catch { setFailed(true); }
    return () => {
      disposed = true;
      pin?.remove();
      if (!map.getContainer()?.isConnected || !map.getStyle()) return;
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    };
  }, [route,map]);
  useEffect(() => () => { if (map) overview.delete(map); }, [map]);
  function showAll() {
    if (!map) return;
    const xs=route.points.map(p=>p[0]),ys=route.points.map(p=>p[1]);
    overview.add(map);
    map.fitBounds([[Math.min(...xs),Math.min(...ys)],[Math.max(...xs),Math.max(...ys)]],
      {padding:40,maxZoom:16,duration:350});
  }
  return <div className="mt-3 space-y-2 rounded-xl bg-indigo-50 p-3 text-slate-900">
    <strong>Route to destination</strong>
    <p className="font-semibold">{Math.ceil(route.duration/60)} min · {(route.distance/1609.344).toFixed(1)} mi · ETA {new Date(route.updated+route.duration*1000).toLocaleTimeString([], {hour:"numeric",minute:"2-digit"})}</p>
    {failed && <p>Route line unavailable.</p>}
    {map && point && <div className="flex gap-2">
      <button type="button" className="rounded-full bg-white px-4 py-2" onClick={()=>{
        overview.delete(map);
        map.stop().jumpTo({center:[point.longitude,point.latitude],zoom:15});
      }}>Center</button>
      <button type="button" className="rounded-full bg-white px-4 py-2" onClick={showAll}>Overview</button>
    </div>}
    <p className="text-xs">Driver’s route · Mapbox estimate at {new Date(route.updated).toLocaleTimeString()} · Blue vehicle · Red destination</p>
  </div>;
}
