import { foregroundPoll } from "../../services/foregroundPoll";
import RecordFilters,{useFilters} from "../../components/RecordFilters";
import {filterRows,dayKey,pages} from "../../components/recordFilter";
//mobile/app/driver/index.tsx

import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useRouter, useLocalSearchParams } from "expo-router";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { Text } from "../../components/DisplaySize";
import { RideMenu } from "../../components/RideMenu";
import DriverActionButton from "../../components/DriverActionButton";
import { beginDriverBooking } from "../../services/driverBookingFlow";
import { apiRequest } from "../../services/api";
import { getAuthToken } from "../../services/auth";

type DriverRide = {
  rideId: string;
  originCity: string;
  destinationCity: string;
  departureTime: string;
  status: string;
  tripCompletedAt?: string | null;
  riderName: string | null;
  unreadCount: number;
  paymentType: string | null;
  fareCents: number;
  distanceMiles?:number|null;
  meter?: { elapsedSeconds: number; distanceMiles: number; fareCents: number } | null;
};
type AvailableRide = {
  rideId: string;
  originCity: string;
  destinationCity: string;
  departureTime: string;
  distanceMiles: number | null;
  passengerCount: number | null;
  paymentType: string | null;
  cashDiscountBps: number;
  estimatedFareCents: number;
};
type ActivityResponse =
  | { ok: true; accepted: DriverRide[]; completed: DriverRide[]; more?:boolean }
  | { ok: false; error: string };
type AvailableResponse =
  | { ok: true; rides: AvailableRide[] }
  | { ok: false; error: string };

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;
function duration(value: number) {
  const seconds = Math.max(0, Math.floor(value));
  const hours = Math.floor(seconds / 3600);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
  const remainder = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${minutes}:${remainder}` : `${minutes}:${remainder}`;
}
function Button({ title, onPress, disabled = false, green = false, secondary = false, compact = false, loading = false }: {
  title: string; onPress: () => void; disabled?: boolean; green?: boolean;
  secondary?: boolean; compact?: boolean; loading?: boolean;
}) {
  return <View style={{ marginTop: 12 }}>
    <DriverActionButton title={title} onPress={onPress} disabled={disabled}
      loading={loading} compact={compact}
      variant={secondary ? "secondary" : green ? "start" : "primary"} />
  </View>;
}
const ui = StyleSheet.create({
  card:{padding:16,borderWidth:1,borderColor:"#dfe5ef",borderRadius:18,backgroundColor:"white",marginBottom:14},
  row:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:8},
  toolbar:{flexDirection:"row",alignItems:"center",gap:10,marginVertical:8},
  heading:{flex:1,fontSize:21,fontWeight:"700",letterSpacing:-0.45,color:"#0f172a"},
  refresh:{width:44,height:44,borderRadius:22,borderWidth:1,borderColor:"#dbe2ee",justifyContent:"center",alignItems:"center",backgroundColor:"white"},
  refreshIcon:{fontSize:24,color:"#4338ca",fontWeight:"600"},
  date:{fontSize:14,fontWeight:"600",color:"#334155",flexShrink:1},
  pill:{borderRadius:8,backgroundColor:"#eef2ff",color:"#4338ca",fontSize:12,fontWeight:"700",paddingHorizontal:10,paddingVertical:5,overflow:"hidden"},
  cash:{backgroundColor:"#e2f7ed",color:"#116044"},
  journey:{paddingVertical:15,marginVertical:12,borderColor:"#e8edf4",borderTopWidth:1,borderBottomWidth:1},
  stop:{flexDirection:"row",gap:11},
  rail:{width:14,alignItems:"center",paddingTop:3},
  dot:{width:12,height:12,borderRadius:6,borderWidth:3,borderColor:"#07845f"},
  square:{width:11,height:11,borderRadius:3,backgroundColor:"#e04450"},
  connector:{flex:1,width:2,backgroundColor:"#dbe2ee",marginTop:4,marginBottom:1},
  caption:{fontSize:11,color:"#586980",letterSpacing:0.75,fontWeight:"700"},
  street:{fontSize:16,color:"#101c34",fontWeight:"700",marginTop:3},
  locality:{fontSize:14,color:"#526177",marginTop:2},
  fare:{fontSize:21,fontWeight:"800",fontVariant:["tabular-nums"],color:"#172554",marginTop:3},
  detail:{fontSize:14,color:"#475569",marginTop:5},
  note:{fontSize:13,color:"#166534",marginTop:10},
});

function Address({address,pickup=false}:{address:string;pickup?:boolean}) {
  const [street,...rest]=(address||"Address unavailable").split(/,\s*/);
  return <View style={ui.stop}>
    <View style={ui.rail}>
      <View style={pickup?ui.dot:ui.square}/>
      {pickup && <View style={ui.connector}/>}
    </View>
    <View style={{flex:1,paddingBottom:pickup?16:0}}>
      <Text maxFontSizeMultiplier={1.4} style={ui.caption}>{pickup?"PICKUP":"DESTINATION"}</Text>
      <Text style={ui.street}>{street}</Text>
      {rest.length>0 && <Text style={ui.locality}>{rest.join(", ")}</Text>}
    </View>
  </View>;
}

function RideSummary({ride,completedAt}:{ride:AvailableRide|DriverRide;completedAt?:number}) {
  const date=new Date(completedAt ?? ride.departureTime);
  const time=Number.isFinite(date.getTime())?date.toLocaleString("en-US",{
    month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit",
    timeZone:"America/Los_Angeles"
  }):"Time unavailable";
  return <>
    <View style={ui.row}>
      <View style={{flexShrink:1}}>
        <Text maxFontSizeMultiplier={1.4} style={ui.caption}>{completedAt!=null?"COMPLETED · PT":"DEPARTURE"}</Text>
        <Text maxFontSizeMultiplier={1.5} style={ui.date}>{completedAt===0?"Time unavailable":time}</Text>
      </View>
      <Text maxFontSizeMultiplier={1.4} style={[ui.pill,ride.paymentType==="CASH"&&ui.cash]}>{ride.paymentType||"Payment unavailable"}</Text>
    </View>
    <View style={ui.journey}>
      <Address pickup address={ride.originCity}/>
      <Address address={ride.destinationCity}/>
    </View>
  </>;
}

const sections = ["Available", "Active", "Today", "History"] as const;

function completion(ride: DriverRide) {
  const time = Date.parse(ride.tripCompletedAt ?? "");
  return Number.isFinite(time) ? time : 0;
}

export default function DriverDashboardScreen() {
  const router = useRouter();
  const [section, setSection] = useState<typeof sections[number]>("Available");
  const {section:requested,visit}=useLocalSearchParams<{section?:string;visit?:string}>();
  useEffect(()=>{
    const target=sections.find(label=>label===requested);
    if(target){setSection(target);list.current?.scrollTo({y:0,animated:false});}
  },[requested,visit]);
  const list = useRef<ScrollView>(null);
  const [accepted, setAccepted] = useState<DriverRide[]>([]);
  const [completed, setCompleted] = useState<DriverRide[]>([]);
  const [available, setAvailable] = useState<AvailableRide[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [availableError, setAvailableError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyRide, setBusyRide] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const actionPending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useFocusEffect(useCallback(() => {
    let cancelled = false;
    let pending = false;
    async function refresh() {
      if (cancelled || pending) return;
      pending = true;
      try {
        const token = await getAuthToken();
        if (!token) throw new Error("Please sign in to continue.");
        const [activityResult, availableResult] = await Promise.allSettled([
          apiRequest<ActivityResponse>("/api/mobile/driver/activity", { token }),
          apiRequest<AvailableResponse>("/api/driver/available-rides", { token }),
        ]);
        if (cancelled) return;
        if (activityResult.status === "fulfilled" && activityResult.value.ok) {
          setAccepted(activityResult.value.accepted);
          setCompleted([...activityResult.value.completed].sort((a,b)=>completion(b)-completion(a)));
          setError(null);
        } else {
          setError(activityResult.status === "rejected"
            ? (activityResult.reason instanceof Error ? activityResult.reason.message : "Unable to load driver activity.")
            : activityResult.value.ok === false ? activityResult.value.error : "Unable to load driver activity.");
        }
        if (availableResult.status === "fulfilled" && availableResult.value.ok) {
          setAvailable(availableResult.value.rides);
          setAvailableError(null);
        } else {
          setAvailableError(availableResult.status === "rejected"
            ? (availableResult.reason instanceof Error ? availableResult.reason.message : "Unable to load requests.")
            : availableResult.value.ok === false ? availableResult.value.error : "Unable to load requests.");
        }
      } catch (error) {
        if (!cancelled) setError(error instanceof Error ? error.message : "Unable to refresh rides.");
      } finally {
        pending = false;
        if (!cancelled) setLoading(false);
      }
    }
    const stop = foregroundPoll(refresh, 5000);
    return () => { cancelled = true; stop(); };
  }, [refreshKey]));

  function openRide(rideId: string) {
    router.push(`/driver/trip/${encodeURIComponent(rideId)}`);
  }
  async function rideAction(rideId: string, action: "book-ride" | "start-route") {
    if (actionPending.current) return;
    const finishBooking = action === "book-ride" ? beginDriverBooking() : () => {};
    actionPending.current = true;
    setBusyRide(rideId);
    setActionError(null);
    try {
      const token = await getAuthToken();
      if (!token) throw new Error("Please sign in.");
      const result = await apiRequest<{ ok: true; conversationId?: string; presetMessage?: string } | { ok: false; error: string }>(
        `/api/driver/${action}`, { token, method: "POST", body: { rideId } }
      );
      if (!result.ok) throw new Error(result.error);
      if (!mounted.current) return;
      if (action === "book-ride") setAvailable((rows) => rows.filter((ride) => ride.rideId !== rideId));
      setRefreshKey((value) => value + 1);
      if (action === "book-ride" && result.conversationId) {
        const query = `welcome=1&conversationId=${encodeURIComponent(result.conversationId)}&prefill=${encodeURIComponent(result.presetMessage ?? "Hi, I will be at your location in 10 minutes.")}`;
        router.push(`/driver/trip/${encodeURIComponent(rideId)}?${query}`);
      } else {
        openRide(rideId);
      }
    } catch (error) {
      if (mounted.current) {
        setActionError(error instanceof Error ? error.message : "Unable to update ride.");
        setRefreshKey((value) => value + 1);
      }
    } finally {
      finishBooking();
      actionPending.current = false;
      if (mounted.current) setBusyRide(null);
    }
  }
  function rideCard(ride: DriverRide) {
    return <View key={ride.rideId} style={ui.card}>
      <RideSummary ride={ride} completedAt={ride.status==="COMPLETED"?completion(ride):undefined}/>
      <View style={ui.row}>
        <View style={{flexShrink:1}}>
          <Text maxFontSizeMultiplier={1.4} style={ui.caption}>{ride.status.replace(/_/g," ")}</Text>
          <Text style={ui.street}>{ride.riderName || "Rider unavailable"}</Text>
        </View>
        <View>
          <Text maxFontSizeMultiplier={1.4} style={ui.caption}>{ride.status==="IN_ROUTE"?"EST. METER FARE":"RIDE FARE"}</Text>
          <Text maxFontSizeMultiplier={1.6} style={ui.fare}>{money(ride.fareCents)}</Text>
        </View>
      </View>
      {ride.meter && <Text style={ui.detail}>GPS {ride.meter.distanceMiles.toFixed(2)} mi · Meter {duration(ride.meter.elapsedSeconds)}</Text>}
      {ride.unreadCount > 0 ? <Text style={{ marginTop: 8, color: "#b91c1c", fontWeight: "700" }}>{ride.unreadCount} unread message(s)</Text> : null}
      {ride.status === "ACCEPTED" ? <Button green loading={busyRide === ride.rideId} title={busyRide === ride.rideId ? "Starting..." : "Start trip / Start meter"} disabled={busyRide !== null} onPress={() => void rideAction(ride.rideId, "start-route")} /> : null}
      {ride.status==="COMPLETED" && ride.paymentType==="CASH" && completion(ride)<=Date.now() && completion(ride)>Date.now()-600000 &&
        <Button secondary compact title="Report unpaid cash" onPress={()=>openRide(ride.rideId)} />}
      <Button secondary compact title={ride.status === "IN_ROUTE" ? "Open running meter" : "View trip details"} onPress={() => openRide(ride.rideId)} />
    </View>;
  }

  const model=useFilters("driver."+section);
  const history=section==="History"||section==="Today";
  const [archive,setArchive]=useState<DriverRide[]|null>(null);
  const [issue,setIssue]=useState("");
  const newest=completed[0]?.rideId;
  useFocusEffect(useCallback(()=>{
    if(!history)return;
    let active=true;
    setArchive(null);
    setIssue("");
    async function fetchHistory(){
      const token=await getAuthToken();
      if(!token)throw new Error("Sign in again.");
      const all=await pages<{completed:DriverRide[];more?:boolean},DriverRide>(
        async page=>{
          const part=await apiRequest<ActivityResponse>("/api/mobile/driver/activity?filterPage="+page,{token});
          if(!part.ok)throw new Error(part.error);
          return part;
        },part=>part.completed,r=>r.rideId,()=>active);
      if(active)setArchive(all.sort((a,b)=>completion(b)-completion(a)));
    }
    void fetchHistory().catch(e=>{if(active)setIssue(e instanceof Error?e.message:"Could not load history.");});
    return ()=>{active=false;};
  },[history,refreshKey,newest]));
  const all=archive??completed;
  const base=section==="Active"?accepted:section==="Today"?all.filter(r=>completion(r)>0&&dayKey(completion(r))===model.today):all;
  const title = section==="Today" ? "Completed today · PT" : section==="History" ? "Ride history" : section+" rides";
  const rows=filterRows(base,model.value,r=>({at:history?completion(r)||undefined:Date.parse(r.departureTime),
    search:[r.originCity,r.destinationCity,r.riderName].join(" "),method:r.paymentType,
    value:r.fareCents,state:r.status,miles:r.meter?.distanceMiles??r.distanceMiles}),model.today);
  const offers=filterRows(available,model.value,r=>({at:Date.parse(r.departureTime),
    search:r.originCity+" "+r.destinationCity,method:r.paymentType,value:r.estimatedFareCents,miles:r.distanceMiles}),model.today);
  const liveRide=accepted.find(r=>r.status==="IN_ROUTE");
  return <>
    <RideMenu role="driver"
      items={sections.map(label=>({label,selected:section===label,select:()=>{
      setSection(label);
      list.current?.scrollTo({y:0,animated:false});
    }}))} />
    <ScrollView ref={list} keyboardShouldPersistTaps="handled" style={{flex:1,backgroundColor:"#f5f7fb"}} contentContainerStyle={{paddingHorizontal:16,paddingBottom:48}}>
    <View style={ui.toolbar}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={1.5} style={ui.heading}>{title}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Refresh rides" disabled={loading}
        onPress={()=>{setLoading(true);setRefreshKey(value=>value+1);}}
        style={({pressed})=>[ui.refresh,pressed&&{backgroundColor:"#e0e7ff"}]}>
        {loading?<ActivityIndicator color="#4338ca"/>:<Text allowFontScaling={false} style={ui.refreshIcon}>↻</Text>}
      </Pressable>
    </View>
    {section!=="Active" && accepted.length>0 && <View style={{marginBottom:12}}><Button green title={accepted.some(r=>r.status==="IN_ROUTE")
      ? "Return to running meter" : "My accepted rides ("+accepted.length+")"} onPress={()=>{
        const live=accepted.find(r=>r.status==="IN_ROUTE");
        if(live) openRide(live.rideId);
        else setSection("Active");
      }} /></View>}
    {error ? <Text style={{ color: "#b91c1c", marginTop: 12 }}>{error}</Text> : null}
    {actionError ? <Text style={{ color: "#b91c1c", marginTop: 12 }}>{actionError}</Text> : null}

    {history&&!archive&&<Text style={{color:"#92400e"}}>{issue||"Loading full history…"} Showing recent records only.</Text>}
    <RecordFilters key={section} model={model} methods distance fixedDay={section==="Today"}
      count={section==="Available"?offers.length:rows.length} total={section==="Available"?available.length:base.length}
      placeholder={section==="Available"?"Search pickup or destination":"Search route or rider"}
      statuses={section==="Active"?["ACCEPTED","IN_ROUTE"]:undefined}
      note={history?"Completion date · Ride fare":"Departure date · Estimated fare"}
      summary={history&&archive&&rows.length?"Ride fares "+money(rows.reduce((total,r)=>total+r.fareCents,0)):undefined}/>
    {section==="Active"&&liveRide&&!rows.includes(liveRide)&&<Button green title="Return to running meter" onPress={()=>openRide(liveRide.rideId)}/>}
    {section==="Active" && <>
    {!loading && !error && rows.length === 0 ? <Text style={{ color: "#6b7280" }}>No matching active rides.</Text> : null}
    {rows.map(rideCard)}
    </>}

    {section==="Available" && <>
    {availableError ? <Text style={{ color: "#b91c1c", marginBottom: 12 }}>{availableError}</Text> : null}
    {!loading && !availableError && offers.length === 0 ? <Text style={{ color: "#6b7280" }}>No matching ride requests.</Text> : null}
    {offers.map((ride) => <View key={ride.rideId} style={ui.card}>
      <RideSummary ride={ride}/>
      <View style={ui.row}>
        <View>
          <Text maxFontSizeMultiplier={1.4} style={ui.caption}>EST. DISTANCE</Text>
          <Text style={ui.street}>{ride.distanceMiles!=null?ride.distanceMiles.toFixed(2)+" mi":"Unavailable"}</Text>
        </View>
        <View>
          <Text maxFontSizeMultiplier={1.4} style={ui.caption}>RIDERS</Text>
          <Text style={ui.street}>{ride.passengerCount??1}</Text>
        </View>
        <View>
          <Text maxFontSizeMultiplier={1.4} style={ui.caption}>EST. FARE</Text>
          <Text maxFontSizeMultiplier={1.6} style={ui.fare}>{money(ride.estimatedFareCents)}</Text>
        </View>
      </View>
      {ride.paymentType === "CASH" && ride.cashDiscountBps > 0 ? <Text style={ui.note}>Includes {ride.cashDiscountBps / 100}% cash discount. Final fare comes from the trip meter.</Text> : null}
      <Button loading={busyRide === ride.rideId} title={busyRide === ride.rideId ? "Booking..." : "Book ride"} disabled={busyRide !== null} onPress={() => void rideAction(ride.rideId, "book-ride")} />
    </View>)}

    </>}
    {(section==="Today" || section==="History") && <>
      {!loading && !error && archive && !rows.length && <Text>No matching completed rides.</Text>}
      {rows.map(rideCard)}
    </>}
  </ScrollView>
  </>;
}
