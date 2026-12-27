//mobile/app/driver/index.tsx

import { useEffect, useRef, useState } from "react";
import { useRouter, useLocalSearchParams } from "expo-router";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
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
  | { ok: true; accepted: DriverRide[]; completed: DriverRide[] }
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
const card = { padding: 20, borderWidth: 1, borderColor: "#e5e7eb", borderRadius: 18, backgroundColor: "#ffffff", marginBottom: 12 };
const heading = { fontSize: 21, fontWeight: "700" as const, color: "#111827", marginBottom: 12, marginTop: 22 };

const day = new Intl.DateTimeFormat("en-US", {timeZone:"America/Los_Angeles",
  year:"numeric",month:"2-digit",day:"2-digit"});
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

  useEffect(() => {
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
    void refresh();
    const interval = setInterval(() => { void refresh(); }, 5000);
    return () => { cancelled = true; clearInterval(interval); };
  }, [refreshKey]);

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
    return <View key={ride.rideId} style={card}>
      <Text style={{ fontSize: 17, fontWeight: "700", color: "#111827" }}>{ride.originCity} → {ride.destinationCity}</Text>
      <Text style={{ marginTop: 8 }}>Rider: {ride.riderName ?? "Not available"}</Text>
      <Text style={{ marginTop: 4 }}>Status: {ride.status}</Text>
      {ride.status==="COMPLETED" ? <Text style={{marginTop:4}}>Completed: {completion(ride)
        ? new Date(completion(ride)).toLocaleString("en-US",{timeZone:"America/Los_Angeles"})+" PT"
        : "Time unavailable"}</Text> : <Text style={{ marginTop: 4 }}>Departure: {new Date(ride.departureTime).toLocaleString()}</Text>}
      <Text style={{ marginTop: 4 }}>Payment: {ride.paymentType ?? "Not available"}</Text>
      <Text style={{ marginTop: 4 }}>{ride.status === "IN_ROUTE" ? "Estimated meter fare" : "Ride fare"}: {money(ride.fareCents)}</Text>
      {ride.meter ? <>
        <Text style={{ marginTop: 4 }}>GPS distance: {ride.meter.distanceMiles.toFixed(2)} miles</Text>
        <Text style={{ marginTop: 4 }}>Meter duration: {duration(ride.meter.elapsedSeconds)}</Text>
      </> : null}
      {ride.unreadCount > 0 ? <Text style={{ marginTop: 8, color: "#b91c1c", fontWeight: "700" }}>{ride.unreadCount} unread message(s)</Text> : null}
      {ride.status === "ACCEPTED" ? <Button green loading={busyRide === ride.rideId} title={busyRide === ride.rideId ? "Starting..." : "Start trip / Start meter"} disabled={busyRide !== null} onPress={() => void rideAction(ride.rideId, "start-route")} /> : null}
      {ride.status==="COMPLETED" && ride.paymentType==="CASH" && completion(ride)<=Date.now() && completion(ride)>Date.now()-600000 &&
        <Button secondary compact title="Report unpaid cash" onPress={()=>openRide(ride.rideId)} />}
      <Button secondary compact title={ride.status === "IN_ROUTE" ? "Open running meter" : "View trip details"} onPress={() => openRide(ride.rideId)} />
    </View>;
  }

  const todayKey = day.format(new Date());
  const today = completed.filter(r=>completion(r)>0 && day.format(completion(r))===todayKey);
  const rows = section==="Today" ? today : completed;
  return <>
    <RideMenu role="driver"
      items={sections.map(label=>({label,selected:section===label,select:()=>{
      setSection(label);
      list.current?.scrollTo({y:0,animated:false});
    }}))} />
    <ScrollView ref={list} style={{flex:1,backgroundColor:"#f9fafb"}} contentContainerStyle={{padding:16,paddingBottom:48}}>
    {section!=="Active" && accepted.length>0 && <Button green title={accepted.some(r=>r.status==="IN_ROUTE")
      ? "Return to running meter" : "My accepted rides ("+accepted.length+")"} onPress={()=>{
        const live=accepted.find(r=>r.status==="IN_ROUTE");
        if(live) openRide(live.rideId);
        else setSection("Active");
      }} />}
    <Button secondary compact title="Refresh rides" onPress={() => setRefreshKey((value) => value + 1)} />
    {loading ? <ActivityIndicator style={{ marginTop: 16 }} size="large" /> : null}
    {error ? <Text style={{ color: "#b91c1c", marginTop: 12 }}>{error}</Text> : null}
    {actionError ? <Text style={{ color: "#b91c1c", marginTop: 12 }}>{actionError}</Text> : null}

    {section==="Active" && <>
    <Text style={heading}>Active rides</Text>
    {!loading && !error && accepted.length === 0 ? <Text style={{ color: "#6b7280" }}>No active rides assigned.</Text> : null}
    {accepted.map(rideCard)}
    </>}

    {section==="Available" && <>
    <Text style={heading}>Available rides</Text>
    {availableError ? <Text style={{ color: "#b91c1c", marginBottom: 12 }}>{availableError}</Text> : null}
    {!loading && !availableError && available.length === 0 ? <Text style={{ color: "#6b7280" }}>No open ride requests available.</Text> : null}
    {available.map((ride) => <View key={ride.rideId} style={card}>
      <Text style={{ fontSize: 17, fontWeight: "700", color: "#111827" }}>{ride.originCity} → {ride.destinationCity}</Text>
      <Text style={{ marginTop: 8 }}>Departure: {new Date(ride.departureTime).toLocaleString()}</Text>
      <Text style={{ marginTop: 4 }}>Estimated route distance: {ride.distanceMiles != null ? `${ride.distanceMiles.toFixed(2)} miles` : "Not available"}</Text>
      <Text style={{ marginTop: 4 }}>Passengers: {ride.passengerCount ?? 1}</Text>
      <Text style={{ marginTop: 4 }}>Payment: {ride.paymentType ?? "Not available"}</Text>
      <Text style={{ marginTop: 4 }}>Estimated fare: {money(ride.estimatedFareCents)}</Text>
      {ride.paymentType === "CASH" && ride.cashDiscountBps > 0 ? <Text style={{ marginTop: 4, color: "#166534" }}>Includes {ride.cashDiscountBps / 100}% cash discount. Final fare comes from the trip meter.</Text> : null}
      <Button compact loading={busyRide === ride.rideId} title={busyRide === ride.rideId ? "Booking..." : "Book Ride"} disabled={busyRide !== null} onPress={() => void rideAction(ride.rideId, "book-ride")} />
    </View>)}

    </>}
    {(section==="Today" || section==="History") && <>
      <Text style={heading}>{section==="Today" ? "Rides completed today · PT" : "Recent ride history"}</Text>
      {section==="History" && <Text style={{color:"#475569",marginBottom:12}}>Up to 20 recent completions, newest first.</Text>}
      {!loading && !error && !rows.length && <Text>{section==="Today" ? "No rides completed today." : "No recent rides."}</Text>}
      {rows.map(rideCard)}
    </>}
  </ScrollView>
  </>;
}
