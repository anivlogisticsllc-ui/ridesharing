"use client";
import {progress,type Step} from "./routeProgress";
import {useEffect, useRef, useState} from "react";

export type Stops = {originLat?:number;originLng?:number;destinationLat?:number;destinationLng?:number};
type XY = [number,number];
type Route = {legs?:{steps:Step[]}[];duration:number;distance:number;geometry:{type:"LineString";coordinates:XY[]}};
type Fix = {rideId:string;latitude:number;longitude:number;accuracy:number;at:number};
const token = process.env.NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim();
export function target(stops:Stops, pickup:boolean):XY|null {
  const x=pickup?stops.originLng:stops.destinationLng;
  const y=pickup?stops.originLat:stops.destinationLat;
  if(typeof x!=="number" || typeof y!=="number" || !(Math.abs(x)<=180 && Math.abs(y)<=90) || (!x&&!y)) return null;
  return [x,y];
}
export function validRoute(r:Route) {
  return Number.isFinite(r?.duration) && r.duration>=0 && Number.isFinite(r.distance) && r.distance>=0 &&
    r.geometry?.type==="LineString" && Array.isArray(r.geometry.coordinates) && r.geometry.coordinates.length>1 &&
    r.geometry.coordinates.every(p=>Array.isArray(p)&&Number.isFinite(p[0])&&Number.isFinite(p[1]));
}

export function RoutePreview({rideId, pickup, stops, map}:{
  rideId:string;pickup:boolean;stops:Stops;map:import("mapbox-gl").Map|null;
}) {
  const end=target(stops,pickup);
  const dest=end?.join(",");
  const [routes,setRoutes]=useState<Route[]>([]);
  const [choice,setChoice]=useState(0);
  const [message,setMessage]=useState("Waiting for vehicle GPS…");
  const [updated,setUpdated]=useState(0);
  const [retry,setRetry]=useState(0);
  const [enabled,setEnabled]=useState(!pickup);
  const selected=routes[choice];
  const current=useRef<Route|undefined>(undefined);
  const [fix,setFix]=useState<Fix|null>(null);
  const steps=selected?.legs?.[0]?.steps ?? [];
  const match=fix && fix.accuracy<=40 ? progress([fix.longitude,fix.latitude],steps) : null;
  const nextStep=match && match.gap<=50 ? steps[match.index+1] : null;
  useEffect(()=>{current.current=selected},[selected]);
  useEffect(()=>{
    if(!map) return;
    const markers:import("mapbox-gl").Marker[]=[];
    let closed=false;
    void import("mapbox-gl").then(({default:gl})=>{
      if(closed) return;
      for(const isPickup of [true,false]){
        const xy=target(stops,isPickup);
        if(!xy) continue;
        const pin=new gl.Marker({color:isPickup?"#059669":"#dc2626",scale:0.8});
        pin.getElement().title=isPickup?"Booked pickup":"Destination";
        pin.setLngLat(xy).addTo(map);
        markers.push(pin);
      }
    }).catch(()=>{if(!closed)setMessage("Stop markers unavailable.")});
    return ()=>{closed=true;markers.forEach(m=>m.remove())};
  },[map,stops.originLat,stops.originLng,stops.destinationLat,stops.destinationLng]);
  useEffect(()=>{
    if(!enabled || !dest) return;
    if(!token?.startsWith("pk.")){setMessage("Check the public Mapbox token.");return}
    let disposed=false, busy=false, next=0, lastFix=0, misses=0, lastRequest=0, lastStamp=0;
    let request:AbortController|undefined;
    async function handle(e:Event){
      const f=(e as CustomEvent<Fix>).detail;
      const now=Date.now();
      if(f?.rideId!==rideId || !Number.isFinite(f.at) || Math.abs(now-f.at)>30000 ||
        !(f.accuracy<=100) || !(Math.abs(f.longitude)<=180 && Math.abs(f.latitude)<=90)) return;
      if(f.at<=lastStamp) return;
      lastFix=now;
      if(busy || document.hidden) return;
      lastStamp=f.at;
      setFix(f);
      const routeSteps=current.current?.legs?.[0]?.steps;
      const gap=routeSteps?.length && f.accuracy<=40 ?
        progress([f.longitude,f.latitude],routeSteps).gap : 0;
      misses=Number.isFinite(gap) && gap>75 ? misses+1 : 0;
      const reroute=misses>=2 && now-lastRequest>=15000;
      if(now<next && !reroute) return;
      misses=0;
      lastRequest=now;
      busy=true;
      next=now+60000;
      request=new AbortController();
      const ctl=request;
      const timeout=setTimeout(()=>ctl.abort(),12000);
      setMessage(reroute?"Off route. Recalculating…":"Checking traffic…");
      try {
        const url="https://api.mapbox.com/directions/v5/mapbox/driving-traffic/"+
          f.longitude+","+f.latitude+";"+dest+"?alternatives=true&steps=true&language=en&geometries=geojson&overview=full&access_token="+encodeURIComponent(token!);
        const res=await fetch(url,{cache:"no-store",signal:ctl.signal});
        if(!res.ok) throw Error();
        const body=await res.json();
        if(disposed) return;
        const options:Route[]=Array.isArray(body.routes)?body.routes.filter(validRoute):[];
        for(const option of options){
          const list=option.legs?.[0]?.steps;
          if(!Array.isArray(list)||list.some(step=>typeof step?.maneuver?.instruction!=="string")) option.legs=[];
        }
        options.sort((a,b)=>a.duration-b.duration);
        setChoice(0);
        setRoutes(options);
        setUpdated(Date.now());
        setMessage(options.length?"":"No driving route found. Check the booked address.");
      } catch {
        if(!disposed){setRoutes([]);setMessage("Route unavailable. Check Mapbox access or retry.")}
      } finally {clearTimeout(timeout);busy=false}
    }
    window.addEventListener("hdriven:route-fix",handle);
    const timer=setInterval(()=>{
      if(!busy && (!lastFix || Date.now()-lastFix>30000)){
        setRoutes([]);setMessage("Waiting for accurate vehicle GPS…");next=0;
      }
    },10000);
    return ()=>{disposed=true;request?.abort();clearInterval(timer);window.removeEventListener("hdriven:route-fix",handle)};
  },[rideId,dest,enabled,retry]);

  useEffect(()=>{
    if(!map || !selected) return;
    const id="hdriven-directions";
    const points=selected.geometry.coordinates;
    const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
    const low=(v:number[])=>v.reduce((a,b)=>Math.min(a,b));
    const high=(v:number[])=>v.reduce((a,b)=>Math.max(a,b));
    try {
      map.addSource(id,{type:"geojson",data:{type:"Feature",properties:{},geometry:selected.geometry}});
      map.addLayer({id,type:"line",source:id,paint:{"line-width":5,"line-color":"#4f46e5","line-opacity":0.86}});
      map.fitBounds([[low(xs),low(ys)],[high(xs),high(ys)]],{padding:36,maxZoom:16,duration:400});
    } catch {setMessage("Route line unavailable. Check the map.")}
    return ()=>{
      if(!map.getContainer()?.isConnected || !map.getStyle()) return;
      if(map.getLayer(id)) map.removeLayer(id);
      if(map.getSource(id)) map.removeSource(id);
    };
  },[map,selected]);

  if(!end) return <p>Booked coordinates unavailable. Check the address with the rider.</p>;

  return <div className="mt-3 space-y-2 rounded-xl bg-indigo-50 p-3 text-slate-900">
    <strong>{pickup?"Route to booked pickup":"Route to destination"}</strong>
    {!enabled ? <button type="button" className="block rounded-full bg-indigo-700 px-4 py-2 text-white" onClick={()=>setEnabled(true)}>Navigate to pickup</button> :
    <>
      {selected && <div>
        {nextStep && match && <div className="mb-2 rounded-lg bg-indigo-900 p-3 text-white">
          <p className="text-xs">Next · {match.ahead<160 ? Math.round(match.ahead*3.28084)+" ft" : (match.ahead/1609.344).toFixed(1)+" mi"}</p>
          <strong>{nextStep.maneuver.instruction}</strong>
        </div>}
        {steps.length>0 && <details className="mb-2"><summary className="cursor-pointer">Turn-by-turn directions</summary>
          <ol className="list-decimal space-y-1 pl-5">{steps.map((step,i)=>
            <li key={i} className={match?.index===i?"font-semibold":""}>{step.maneuver.instruction}</li>)}</ol>
        </details>}
        <p className="text-lg font-semibold">{Math.ceil(selected.duration/60)} min · {(selected.distance/1609.344).toFixed(1)} mi · ETA {new Date(updated+selected.duration*1000).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})}</p>
        {routes.length>1 && routes.map((r,i)=><button key={i} type="button" aria-pressed={choice===i} className={"mr-2 mt-2 rounded-full px-3 py-1 "+(choice===i?"bg-indigo-700 text-white":"bg-white")} onClick={()=>setChoice(i)}>{i?"Option "+(i+1):"Fastest"} · {Math.ceil(r.duration/60)} min</button>)}
        <p className="mt-1 text-xs">Mapbox route estimate · Updated {new Date(updated).toLocaleTimeString()}. Each refresh shows the fastest available route.</p>
      </div>}
      {message && <p role="status">{message}</p>}
      <button type="button" className="underline" onClick={()=>{setRetry(n=>n+1);setMessage("Waiting for vehicle GPS…")}}>Refresh route</button>
    </>}
    <p className="text-xs">Green · pickup · Red · destination · Blue · {pickup?"rider GPS":"vehicle GPS"}</p>
    <p className="text-xs">{pickup?"Directions use the booked pickup.":"Keep HDRIVEN open for GPS metering. Route estimates do not affect the fare."}</p>
  </div>;
}
