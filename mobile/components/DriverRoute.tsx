import { vehiclePublisherId } from "../services/liveLocation";
import { getAuthToken } from "../services/auth";
import { apiRequest } from "../services/api";
import { useEffect, useMemo, useRef, useState } from "react";
import * as Speech from "expo-speech";
import { Pressable, View, Platform, useWindowDimensions } from "react-native";
import { Text } from "./DisplaySize";
import VehicleTrackingMap from "./VehicleTrackingMap";
import { LanePreview } from "./LanePreview";
import { departure, isJunction, junctionCue, previewDistance, speedColor, splitSide, course, cueKey, laneGuide, limitMph, mph, type Fix, type Lane, type Limit } from "./navigation";
import { progress, type Step } from "./routeProgress";

type Point = { latitude: number; longitude: number };
export type Mirror = {trip?:string; points:[number,number][]; duration:number; distance:number; revision:string; expires:number; updated:number};
type Incident = {type:string; description?:string; closed?:boolean; start_time?:string; end_time?:string};
type Route = {
  distance: number; duration: number;
  geometry: { coordinates: [number, number][] };
  legs: { annotation?: { maxspeed?: Limit[] }; steps: (Step & { intersections?: {lanes?:Lane[]}[]; distance?:number; duration?:number; voiceInstructions?: {distanceAlongGeometry:number; announcement:string}[] })[]; incidents?:Incident[] }[];
};
const token = process.env.EXPO_PUBLIC_MAPBOX_ACCESS_TOKEN?.trim();
function valid(r: Route) {
  const points = r?.geometry?.coordinates;
  const steps = r?.legs?.[0]?.steps;
  return Number.isFinite(r?.duration) && r.duration >= 0 && Number.isFinite(r.distance) && r.distance >= 0 &&
    Array.isArray(points) && points.length > 1 && points.every(p => Array.isArray(p) &&
      Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90) &&
    Array.isArray(steps) && steps.every(s => typeof s?.maneuver?.instruction === "string");
}
function minutes(r: {duration:number}) { return Math.ceil(r.duration / 60); }

type TimedStep = {distance?:number; duration?:number};
function remainingEstimate(steps: TimedStep[], index: number, ahead: number) {
  const current = steps[index];
  if (!current || !Number.isFinite(ahead) || ahead < 0) return null;
  let distance = 0, duration = 0;
  for (let i=index; i<steps.length; i++) {
    const {distance:d, duration:t} = steps[i];
    if (d == null || t == null || !Number.isFinite(d) || !Number.isFinite(t) || d<0 || t<0) return null;
    const fraction = i===index && d>0 ? Math.min(1,ahead/d) : 1;
    distance += d*fraction;
    duration += t*fraction;
  }
  return {distance,duration};
}

export default function DriverRoute({ address, rideId, pickup, lat, lng, fix, shared, mirror, phoneActive }: {
  address?:string|null; mirror:Mirror|null; phoneActive:boolean;
  rideId: string; pickup: boolean; lat?: number; lng?: number; fix: Fix | null; shared: Point | null;
}) {
  const end = useMemo(() => typeof lat === "number" && typeof lng === "number" &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng)
    ? { latitude: lat, longitude: lng } : null, [lat, lng]);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [choice, choose] = useState(0);
  const [expanded, expand] = useState(false);
  const [message, setMessage] = useState("");
  const [updated, setUpdated] = useState(0);
  const [retry, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const last = useRef(0);
  const retryDelay = useRef(0);
  const manual = useRef(0);
  const misses = useRef(0);
  const stamp = useRef(0);
  const {height} = useWindowDimensions();
  const [banner, setBanner] = useState(115);
  const [heading, setHeading] = useState<number|null>(null);
  const previous = useRef<Fix|null>(null);
  useEffect(()=>{
    const before=previous.current;
    if (!fix) { previous.current=null; return; }
    setHeading(last=>course(fix,before,last));
    if (!before || fix.at-before.at>=4000 || (fix.heading ?? -1)>=0 && (fix.speed ?? -1)>=0)
      previous.current=fix;
  },[fix]);
  const [voice, setVoice] = useState(true);
  const preferredVoice = useRef<string | undefined>(undefined);
  useEffect(()=>{
    let active=true;
    void Speech.getAvailableVoicesAsync().then(voices=>{
      const us=voices.filter(v=>/^en[-_]US/i.test(v.language));
      const best=us.find(v=>/premium|natural/i.test(v.name)) ??
        us.find(v=>/enhanced/i.test(String(v.quality))) ??
        us.find(v=>/samantha|ava/i.test(v.name));
      if (active) preferredVoice.current=best?.identifier;
    }).catch(()=>{ /* The platform default is still available. */ });
    return ()=>{active=false;};
  },[]);
  const [voiceError,setVoiceError] = useState(false);
  const spoken = useRef(new Map<string,number>());
  const route = phoneActive ? undefined : routes[choice];
  const [shareFailed, setShareFailed] = useState(false);
  useEffect(() => {
    setShareFailed(false);
    if (pickup || !route || !updated) return;
    const { distance, duration, geometry } = route;
    const coords = geometry.coordinates;
    const size = Math.min(2000, coords.length);
    const points = Array.from({length:size}, (_,i) =>
      coords[Math.round(i*(coords.length-1)/(size-1))].map(v => Number(v.toFixed(6))));
    const body = { rideId, publisher:vehiclePublisherId, nativeGps:Platform.OS !== "web", updated, selectedAt: Math.max(Date.now(),updated), points, distance, duration };
    let closed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function publish(attempt: number) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const token = await getAuthToken();
        if (closed || !token) return;
        await apiRequest("/api/mobile/location/live", { token, method:"POST", signal:controller.signal, body });
      } catch {
        if (closed) return;
        if (attempt < 3) timer = setTimeout(() => void publish(attempt+1), 3000*(attempt+1));
        else setShareFailed(true);
      } finally { clearTimeout(timeout); }
    }
    void publish(0);
    return () => { closed = true; clearTimeout(timer); };
  }, [rideId, pickup, route, updated]);
  const fallback = !pickup && (!fix || !route) ? mirror : null;
  const line = useMemo(() => (fallback?.points ?? route?.geometry.coordinates)?.map(([longitude, latitude]) =>
    ({ latitude, longitude })), [route,fallback]);
  const steps = route?.legs[0]?.steps;
  const match = useMemo(() => fix && steps && fix.accuracy != null && fix.accuracy <= 40
    ? progress([fix.longitude, fix.latitude], steps) : null, [fix, steps]);
  const displaced=!!fix && !!match && departure(fix,match.gap,match.bearing);
  const next = steps && match && !displaced && match.gap <= 50 ? steps[match.index + 1] : null;

  // The parent keys this component by trip, phase and target. Cancel on every change.
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    last.current = 0;
  }, []);
  useEffect(() => {
    if (!fix || !end || !token?.startsWith("pk.") || request.current) return;
    const now = Date.now();
    if (now - fix.at > 15000 || fix.at > now + 5000) return;
    if (stamp.current !== fix.at) {
      stamp.current = fix.at;
      misses.current = displaced ? misses.current + 1 : 0;
    }
    const forced = retry !== manual.current;
    const offRoute = displaced && misses.current >= ((match?.gap ?? 0)>50 ? 2 : 3);
    const wait = retryDelay.current || (offRoute ? 8000 : 120000);
    if (!forced && now - last.current < wait) return;
    manual.current = retry;
    last.current = now;
    misses.current = 0;
    const ctl = new AbortController();
    request.current = ctl;
    const timeout = setTimeout(() => ctl.abort(), 12000);
    setBusy(true);
    setMessage(offRoute ? "Off route. Recalculating…" : "Checking traffic…");
    const url = "https://api.mapbox.com/directions/v5/mapbox/driving-traffic/" +
      fix.longitude + "," + fix.latitude + ";" + end.longitude + "," + end.latitude +
      "?alternatives=true&steps=true&voice_instructions=true&voice_units=imperial&language=en&geometries=geojson&overview=full&access_token=" + encodeURIComponent(token);
    void (async () => {
      try {
        let res = await fetch(url + "&annotations=maxspeed", { signal: ctl.signal });
        if (res.status===422) res = await fetch(url, { signal: ctl.signal });
        if (res.status === 401 || res.status === 403) {
          if (request.current === ctl) {
            retryDelay.current = 120000;
            last.current = Date.now();
            setMessage("Directions access denied. Use another navigation app.");
          }
          return;
        }
        if (!res.ok) throw Error();
        const data = await res.json() as { routes?: Route[] };
        const list = Array.isArray(data.routes) ? data.routes.filter(valid).sort((a,b) => a.duration-b.duration) : [];
        if (!list.length) throw Error();
        if (request.current !== ctl) return;
        retryDelay.current = 0;
        setRoutes(list);
        choose(0);
        setUpdated(Date.now());
        setMessage("");
      } catch {
        if (request.current === ctl) {
          last.current = Date.now();
          retryDelay.current = Math.min(120000, retryDelay.current * 2 || 10000);
          // Keep the previous geometry during a temporary request failure.
          setMessage("Directions unavailable. Retrying automatically with fresh GPS.");
        }
      } finally {
        clearTimeout(timeout);
        if (request.current === ctl) { request.current = null; setBusy(false); }
      }
    })();
  }, [end, fix, match, retry, displaced]);

  const status = !end ? "Location unavailable. Confirm the address before driving."
    : !token?.startsWith("pk.") ? "Directions unavailable in this build. Use another navigation app."
    : !fix ? "Waiting for fresh vehicle GPS…" : message;
  const incident = route?.legs[0]?.incidents?.find(i => i &&
    (i.closed || ["road_closure","road_hazard","disabled_vehicle","accident","lane_restriction","construction"].includes(i.type)) &&
    !(Date.parse(i.start_time ?? "") > Date.now()) && !(Date.parse(i.end_time ?? "") <= Date.now()));
  const hazard = incident ? (incident.closed ? "Road closure" : incident.type.replace(/_/g," ")) +
    (incident.description ? " · "+incident.description : "") : "";
  const junctionStages=useRef(new Map<string,number>());
  const lastPrompt=useRef(0);
  const trusted = !!fix && Date.now()-fix.at<=6000 && !!match && !displaced && match.gap <= 50 && !pickup && !phoneActive && !retryDelay.current;
  const junction=next && isJunction(next.maneuver);
  const cue = trusted && match && !junction ? steps?.[match.index]?.voiceInstructions
    ?.filter(v => Number.isFinite(v.distanceAlongGeometry) && v.distanceAlongGeometry >= match.ahead &&
      v.distanceAlongGeometry - match.ahead < Math.max(65,(fix?.speed ?? 0)*4) && typeof v.announcement === "string")
    .sort((a,b)=>a.distanceAlongGeometry-b.distanceAlongGeometry)[0]?.announcement : undefined;
  useEffect(() => {
    if (!voice || !trusted) return;
    const now = Date.now();
    if (!fix || now-fix.at>15000) return;
    const phrases:string[]=[];
    const early=next && match ? junctionCue(next.maneuver,match.ahead,junctionStages.current) : null;
    if (early && (now-lastPrompt.current>=6000 || !junctionStages.current.has(early.key))) {
      junctionStages.current.set(early.key,early.stage);
      phrases.push(early.text);
    }
    if (cue && match && next && !(match.ahead>25 && /you have arrived/i.test(cue))) {
      const key=cueKey(next,match.ahead);
      if (!spoken.current.has(key) && now-(spoken.current.get("phrase:"+cue) ?? 0)>12000) {
        spoken.current.set("phrase:"+cue,now);
        spoken.current.set(key,now);
        phrases.push(cue);
      }
    }
    if (phrases.length) lastPrompt.current=now;
    if (!phrases.length && now-lastPrompt.current>10000 && hazard && now-(spoken.current.get("hazard:"+hazard) ?? 0)>90000) {
      spoken.current.set("hazard:"+hazard,now);
      phrases.push("Reported on route: "+hazard);
    }
    if (!phrases.length) return;
    Speech.speak(phrases.join(". "), {voice:preferredVoice.current, rate:0.96, language:"en-US",onError:()=>setVoiceError(true)});
  },[voice,trusted,cue,hazard,fix,match,next]);
  useEffect(() => () => { if (voice) void Speech.stop(); },[voice]);
  useEffect(()=>{
    if (displaced && voice) void Speech.stop();
  },[displaced,voice]);
  const summary = fallback ?? (fix && !retryDelay.current ? route : undefined);
  const when = fallback?.updated ?? updated;
  const guided = trusted && next && match;
  const speed=mph(fix,Date.now());
  const highway=(speed ?? 0)>=45;
  const close=!!next && !!match && !displaced && match.gap<=18 && !!fix && Date.now()-fix.at<=6000 && (fix.accuracy ?? Infinity)<=18 && !retryDelay.current;
  const near=close && !!match && match.ahead<=(junction ? 240 : highway ? 155 : 105);
  const lanes=!pickup && close && match && next && match.ahead<=previewDistance(next.maneuver,speed)
    ? laneGuide(next?.intersections?.[0]?.lanes) : null;
  const limit=useMemo(()=>!displaced && fix && route && speed!=null && match && match.gap<=15 && !retryDelay.current
    ? limitMph(fix,route.geometry.coordinates,route.legs[0]?.annotation?.maxspeed) : null,
    [fix,route,speed,match,message,displaced]);
  const distanceLabel = guided ? (guided.ahead < 160 ? Math.round(guided.ahead * 3.28084)+" ft" :
    (guided.ahead / 1609.344).toFixed(1)+" mi") : "";
  const instruction = guided && next ?
    (guided.ahead>25 && next.maneuver.type==="arrive" ? "Continue to destination" : next.maneuver.instruction) :
    phoneActive ? "Phone GPS · Shared view" : status || (!route ? "Checking route…" :
      displaced || !match || match.gap > 50 ? "Checking route position…" : "Route to destination");

  // Estimates only. Never send projected distance or time to the fare meter.
  const remaining = guided && steps ? remainingEstimate(steps,guided.index,guided.ahead) : null;
  const estimate = displaced ? undefined : remaining ?? summary;
  const etaBase = remaining && fix ? fix.at : when;
  const gps = phoneActive ? "Shared view" : !fix ? "Waiting for GPS" :
    fix.accuracy == null || fix.accuracy>40 ? "Low GPS accuracy" : "GPS active";
  return <>
    {!pickup && <View onLayout={e=>setBanner(Math.ceil(e.nativeEvent.layout.height))} style={{backgroundColor:"#233d70",paddingHorizontal:14,paddingVertical:10,gap:5}}>
      <View style={{flexDirection:"row",alignItems:"center",gap:10}}>
        <View style={{flex:1,gap:3}}>
          <Text maxFontSizeMultiplier={1.4} style={{color:"#bfdbfe",fontSize:13,fontWeight:"700"}}>
            {distanceLabel ? "Next in "+distanceLabel+"  ·  " : ""}{gps}
          </Text>
          <Text style={{color:"white",fontSize:20,fontWeight:"700"}}>{instruction}</Text>
        </View>
        {!phoneActive && <Pressable accessibilityRole="button" accessibilityLabel={voice?"Mute directions":"Enable directions"} onPress={()=>{
          setVoiceError(false); setVoice(!voice);
          if (!voice) Speech.speak("Voice guidance on",{language:"en-US",voice:preferredVoice.current,rate:0.96,onError:()=>setVoiceError(true)});
        }} style={{minWidth:50,minHeight:50,alignItems:"center",justifyContent:"center",backgroundColor:"#10233e",borderRadius:15}}>
          <Text allowFontScaling={false} style={{fontSize:22}}>{voice ? "🔊" : "🔇"}</Text>
        </Pressable>}
      </View>
      {estimate && <Text style={{color:"#fff",fontWeight:"600",fontSize:14}}>
        {remaining ? "" : fallback ? "Shared estimate · " : "Route estimate · "}{minutes(estimate)} min · {(estimate.distance / 1609.344).toFixed(1)} mi · ETA {new Date(etaBase + estimate.duration * 1000).toLocaleTimeString([], { hour:"numeric", minute:"2-digit" })}
      </Text>}
      {!!address && <Text numberOfLines={1} style={{fontSize:13,color:"#dbeafe"}}>{address}</Text>}
      {voiceError && <Text style={{color:"#fde68a"}}>Voice unavailable</Text>}
      {!!hazard && fix && <Text style={{color:"#fde68a",fontWeight:"700"}}>Reported on route · {hazard}</Text>}
    </View>}
    <View>
    <VehicleTrackingMap location={fix ?? shared} riderOnly={pickup && !fix}
      navigation={Platform.OS==="web" ? undefined : {heading:fix ? heading : null, near, highway}}
      height={pickup ? 280 : Math.max(245,Math.round(height*0.80)-banner)}
      line={line} target={end} pickup={pickup} rider={pickup && fix ? shared : null} />
    {Platform.OS!=="web" && speed!=null && <View pointerEvents="none" style={{position:"absolute",top:10,right:10,flexDirection:"row",gap:5}}>
      {limit!=null && <View style={{backgroundColor:"white",borderColor:"#111827",borderWidth:2,borderRadius:7,minWidth:52,padding:4,alignItems:"center"}}>
        <Text allowFontScaling={false} style={{color:"#111827",fontWeight:"800",fontSize:11}}>LIMIT</Text>
        <Text allowFontScaling={false} style={{color:"#111827",fontWeight:"800",fontSize:22}}>{limit}</Text>
      </View>}
      <View style={{backgroundColor:speedColor(speed,limit),borderRadius:10,minWidth:56,padding:6,alignItems:"center"}}>
        <Text allowFontScaling={false} style={{color:"white",fontWeight:"700",fontSize:11}}>MPH</Text>
        <Text allowFontScaling={false} style={{color:"white",fontWeight:"800",fontSize:22}}>{speed}</Text>
      </View>
    </View>}
    {Platform.OS!=="web" && lanes && next && match && <LanePreview lanes={lanes}
      side={splitSide(next.maneuver,lanes)} large={match.ahead<=(junction ? 805 : 190)} />}
    </View>
    <View style={{ marginTop: 6, backgroundColor: "#eef2ff", borderRadius: 12, padding: 12, gap: 8 }}>
      <Text style={{ fontWeight: "700" }}>{pickup ? "Route to booked pickup" : "Route to destination"}</Text>
      {!!address && <Text style={{color:"#334155"}}>{address}</Text>}
      {shareFailed ? <Text>Route sharing unavailable. Refresh route to retry.</Text> : null}
      {status && pickup ? <Text>{status}</Text> : null}
      {pickup && summary && <Text>{minutes(summary)} min · {(summary.distance / 1609.344).toFixed(1)} mi · ETA {new Date(when + summary.duration * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</Text>}
      {fallback && <Text>Shared route · Updated {new Date(when).toLocaleTimeString()}</Text>}
      {route && fix ? <>
        {pickup && next && match && !busy && <Text>{match.ahead>25 && next.maneuver.type==="arrive" ? "Continue to pickup" : next.maneuver.instruction}</Text>}
        {routes.length > 1 ? <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {routes.map((r,i) => <Pressable key={i} accessibilityRole="button" accessibilityState={{selected:i===choice}}
            disabled={busy} onPress={() => { choose(i); misses.current = 0; }} style={{ padding: 10, borderRadius: 12, backgroundColor: choice===i ? "#3730a3" : "white" }}>
            <Text style={{color: choice===i ? "white" : "#111827"}}>{i ? "Option "+(i+1) : "Fastest"} · {minutes(r)} min</Text>
          </Pressable>)}
        </View> : null}
        {steps?.length ? <Pressable accessibilityRole="button" onPress={() => expand(!expanded)} style={{ paddingVertical: 8 }}>
          <Text style={{ color: "#1d4ed8" }}>{expanded ? "Hide directions" : "Turn-by-turn directions"}</Text>
        </Pressable> : null}
        {expanded && steps?.map((s,i) => <Text key={i}>{i+1}. {s.maneuver.instruction}</Text>)}
        <Text style={{fontSize:12}}>Mapbox · Updated {new Date(updated).toLocaleTimeString()}. Refresh selects the fastest route.</Text>
      </> : null}
      {end && fix && token?.startsWith("pk.") ? <Pressable accessibilityRole="button" disabled={busy} onPress={() => refresh(n => n+1)} style={{ paddingVertical: 8 }}>
        <Text style={{ color: "#1d4ed8" }}>Refresh route</Text>
      </Pressable> : null}
      <Text style={{fontSize:12}}>{pickup ? (fix ? "Blue vehicle · Green pickup · Orange rider GPS" : "Blue rider GPS · Green pickup") : "Blue vehicle · Red destination"} · Route estimates do not affect the meter.</Text>
    </View>
  </>;
}
