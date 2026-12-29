import * as SecureStore from "expo-secure-store";
import { tripPhase, pickupMark, type PickupMark } from "../../../components/navigation";
import { useKeepAwake } from "expo-keep-awake";
import { BackgroundStatus } from "../../../components/BackgroundStatus";
import { stopBackground } from "../../../services/vehicleBackground";
import { ScreenButton } from "../../../components/ScreenButton";
//mobile/app/driver/trip/[rideId].tsx

import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useEffect, useRef, useState } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, Platform, Pressable, ScrollView, View } from "react-native";
import { Text } from "../../../components/DisplaySize";

import { apiRequest } from "../../../services/api";
import { getAuthToken } from "../../../services/auth";
import { chooseExpoBrowser, onVehicleFix, startVehicleLiveLocation, stopVehicleLiveLocation } from "../../../services/liveLocation";
import { ReportCash } from "../../../components/CashActions";
import { DriverMenu } from "../../../components/RideMenu";
import DriverBookingChatModal from "../../../components/DriverBookingChatModal";
import DriverActionButton from "../../../components/DriverActionButton";
import DriverRoute, { type Mirror } from "../../../components/DriverRoute";

// Show a GPS warning only after this long without a fresh position.
const GPS_WARNING_DELAY_MS = 60_000;

type DriverMeter = {
  rideId: string;
  elapsedSeconds: number;
  distanceMiles: number;
  fareCents: number;
  running: boolean;
  startedAt: string;
  stoppedAt: string | null;
};

type DriverPayment = {
  status: string;
  paymentType: string | null;
  tipStatus: string | null;
  tipAmountCents: number;
  tipPercent: number | null;
  capturedAt: string | null;
  totalChargedCents: number | null;
};

type DriverRide = {
  rideId: string;
  originCity: string;
  destinationCity: string;
  originLat?: number;
  originLng?: number;
  destinationLat?: number;
  destinationLng?: number;
  departureTime: string;
  status: string;
  riderName: string | null;
  riderPublicId: string | null;
  bookingId: string | null;
  paymentType: string | null;
  cashDiscountBps: number | null;
  conversationId: string | null;
  unreadCount: number;
  tripStartedAt: string | null;
  tripCompletedAt: string | null;
  distanceMiles: number | null;
  fareCents: number;
  meter?: DriverMeter | null;
  payment?: DriverPayment | null;
};

type DriverActivityResponse =
  | {
      ok: true;
      activeRide: DriverRide | null;
      accepted: DriverRide[];
      completed: DriverRide[];
    }
  | { ok: false; error: string };

type LocationSource = "RIDER" | "VEHICLE";

type LocationPoint = {
  source: LocationSource;
  latitude: number;
  longitude: number;
  recordedAt: string;
};

type LiveLocationResponse =
  | {
      ok: true;
      rideId: string;
      rideStatus: string;
      trackingActive: boolean;
      nativeGps?: boolean;
      route?: Mirror | null;
      locations: LocationPoint[];
      lastKnownLocations?: LocationPoint[];
    }
  | { ok: false; error: string };

type Position = {
  latitude: number;
  longitude: number;
};

function formatMoney(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function formatDuration(seconds: number) {
  const total = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;

  const minutesLabel = String(minutes).padStart(2, "0");
  const secondsLabel = String(remainder).padStart(2, "0");

  return hours > 0
    ? `${hours}:${minutesLabel}:${secondsLabel}`
    : `${minutesLabel}:${secondsLabel}`;
}

function DetailRow({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <View style={{flexDirection:"row",alignItems:"center",gap:12,paddingVertical:9,
      borderBottomWidth:1,borderBottomColor:"#e2e8f0"}}>
      <Text style={{width:"31%",maxWidth:140,fontSize:13,color:"#52627a"}}>{label}</Text>
      <Text selectable style={{flex:1,fontSize:14,color:"#111827",fontWeight:"600"}}>{value}</Text>
    </View>
  );
}

function MeterAwake() {
  useKeepAwake();
  return null;
}

export default function DriverTripDetailsScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ rideId?: string; welcome?: string; conversationId?: string; prefill?: string }>();
  const rideId = typeof params.rideId === "string" ? params.rideId : "";

  const insets=useSafeAreaInsets();
  const [voice,setVoice]=useState(true);
  const [viewport,setViewport]=useState(0);
  const startedId=useRef("");
  const [savedPickup,setSavedPickup]=useState<PickupMark|null>(null);
  useEffect(()=>{
    if (!rideId || Platform.OS==="web") return;
    let disposed=false;
    void SecureStore.getItemAsync("hdriven.pickup."+rideId).then(raw=>{
      if (!raw || disposed) return;
      const mark=JSON.parse(raw) as PickupMark;
      if (mark?.trip===rideId && Number.isFinite(mark.latitude) && Number.isFinite(mark.longitude)
          && Number.isFinite(mark.yards) && mark.yards>300)
        setSavedPickup(prev=>prev?.trip===rideId ? prev : mark);
    }).catch(()=>{});
    return ()=>{disposed=true;};
  },[rideId]);
  const meterHeader=useRef<View>(null);
  const [headerY,setHeaderY]=useState(0);
  const [chatOpen, setChatOpen] = useState(false);
  const [chatConversationId, setChatConversationId] = useState<string | null>(null);
  const [chatPrefill, setChatPrefill] = useState("");
  const welcomeKey = useRef<string | null>(null);
  useEffect(() => {
    if (params.welcome !== "1" || typeof params.conversationId !== "string" || !params.conversationId) return;
    const key = `${rideId}:${params.conversationId}`;
    if (welcomeKey.current === key) return;
    welcomeKey.current = key;
    setChatConversationId(params.conversationId);
    setChatPrefill(typeof params.prefill === "string" ? params.prefill : "Hi, I will be at your location in 10 minutes.");
    setChatOpen(true);
  }, [rideId, params.welcome, params.conversationId, params.prefill]);

  function closeChat() {
    setChatOpen(false);
    setRefreshKey((value) => value + 1);
    router.setParams({ welcome: "0", prefill: "" });
  }

  const [refreshKey, setRefreshKey] = useState(0);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const actionPending = useRef(false);

  async function performRideAction(action: "start-route" | "complete-ride") {
    if (actionPending.current || !rideId) return;
    const targetRideId = rideId;
    // Freeze the vehicle fix at the tap. Never substitute a later position along the route.
    const candidate=action==="start-route" && isAccepted && Platform.OS!=="web"
      ? pickupMark(targetRideId,currentRide?.originLat,currentRide?.originLng,localFix,Date.now()) : null;
    actionPending.current = true;
    setActionBusy(true);
    setActionError(null);
    try {
      const token = await getAuthToken();
      if (!token) throw new Error("Please sign in.");
      const result = await apiRequest<{ ok: true } | { ok: false; error: string }>(
        `/api/driver/${action}`,
        { token, method: "POST", body: { rideId: targetRideId } }
      );
      if (!result.ok) throw new Error(result.error);
      if (action === "start-route") {
        if (candidate) {
          setSavedPickup(candidate);
          void SecureStore.setItemAsync("hdriven.pickup."+targetRideId,JSON.stringify(candidate),
            {keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY}).catch(()=>{});
        }
        startedId.current=targetRideId;
        setRide(prev=>prev?.rideId===targetRideId
          ? {...prev,status:tripPhase(prev,targetRideId)} : prev);
        chooseExpoBrowser(targetRideId);
      }
      if (action === "complete-ride") { setFinishedId(targetRideId); stopBackground(targetRideId); stopVehicleLiveLocation(); }
      setRefreshKey((value) => value + 1);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "Unable to update ride. Please retry.");
      // A timeout can occur after the server commits. Refresh the authoritative state.
      setRefreshKey((value) => value + 1);
    } finally {
      actionPending.current = false;
      setActionBusy(false);
    }
  }

  const [ride, setRide] = useState<DriverRide | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mapPosition, setMapPosition] = useState<(Position & { trip: string; source: LocationSource }) | null>(null);
  const [locationMessage, setLocationMessage] = useState<string | null>(
    null
  );

  const currentRide = ride?.rideId === rideId ? ride : null;
  const isAccepted = currentRide?.status === "ACCEPTED";
  const isLive = currentRide?.status === "IN_ROUTE";
  const isCompleted = currentRide?.status === "COMPLETED";

  const actualPickup=(isLive || isCompleted) && savedPickup?.trip===rideId ? savedPickup : null;
  const meter =
    currentRide?.meter?.rideId === rideId &&
    (isLive || (isCompleted && !currentRide.meter.running))
      ? currentRide.meter
      : null;

  useEffect(() => {
    setActionError(null);
  }, [rideId, currentRide?.status]);

  useEffect(() => {
    let cancelled = false;
    let pending = false;

    if (refreshKey === 0) {
      setRide(null);
      setLoading(true);
    }
    setError(null);

    async function loadRide() {
      if (cancelled || pending) return;

      if (!rideId) {
        setError("Ride ID is missing.");
        setLoading(false);
        return;
      }

      pending = true;

      try {
        const token = await getAuthToken();
        if (cancelled) return;

        if (!token) {
          setError("Please sign in.");
          return;
        }

        const response = await apiRequest<DriverActivityResponse>(
          "/api/mobile/driver/activity?completedRideId="+encodeURIComponent(rideId),
          { token }
        );

        if (cancelled) return;

        if (!response.ok) {
          setError(response.error);
          return;
        }

        const found = [...response.accepted, ...response.completed].find(
          (item) => item.rideId === rideId
        );

        if (!found) {
          setRide(null);
          setError("Ride not found.");
          return;
        }

        const status=tripPhase(found,startedId.current);
        if (status==="IN_ROUTE") startedId.current=found.rideId;
        setRide({...found,status});
        setError(null);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load trip details."
          );
        }
      } finally {
        pending = false;
        if (!cancelled) setLoading(false);
      }
    }

    void loadRide();

    const interval = setInterval(() => {
      void loadRide();
    }, 3000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [rideId, refreshKey]);

  const trackingActive = isAccepted || isLive;

  const [gpsNotice, setGpsNotice] = useState<string | null>(null);
  const [gpsAttempt, setGpsAttempt] = useState(0);
  const [finishedId,setFinishedId] = useState("");
  const sharing = trackingActive && finishedId !== rideId;

  // Foreground vehicle sharing belongs to this trip screen, including its chat modal.
  useEffect(() => {
    setGpsNotice(null);
    if (rideId && sharing) void startVehicleLiveLocation(rideId, setGpsNotice);
    else stopVehicleLiveLocation();
    return () => stopVehicleLiveLocation();
  }, [rideId, sharing, gpsAttempt]);

  const desiredSource: LocationSource | null =
    currentRide?.status === "ACCEPTED"
      ? "RIDER"
      : currentRide?.status === "IN_ROUTE"
        ? "VEHICLE"
        : null;

  const [mirror,setMirror] = useState<Mirror | null>(null);
  const [phoneActive,setPhoneActive] = useState(false);
  const [confirmStop,setConfirmStop] = useState(false);
  useEffect(()=>{ setConfirmStop(false); },[rideId,isLive]);
  const tripScroll = useRef<ScrollView>(null);
  useEffect(() => {
    if (trackingActive) tripScroll.current?.scrollTo({y:0,animated:false});
  }, [trackingActive,isLive,rideId]);
  const [localFix, setLocalFix] = useState<(Position & { speed?: number | null; heading?: number | null; trip: string; at: number; accuracy: number | null }) | null>(null);
  useEffect(() => {
    setLocalFix(null);
    // The vehicle source stays the same from pickup to meter start.
    // Preserve an unexpired fix until its original 15-second deadline.
    if (!rideId || !sharing) return;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;
    const unsubscribe = onVehicleFix((trip, fix) => {
      if (trip !== rideId || fix.at <= latest) return;
      latest = fix.at;
      setLocalFix({ trip, ...fix });
      clearTimeout(expiry);
      expiry = setTimeout(() => setLocalFix(null), Math.max(0, fix.at + 15000 - Date.now()));
    });
    return () => { unsubscribe(); clearTimeout(expiry); };
  }, [rideId, sharing]);

  useEffect(() => {
    setMapPosition(null);
    setLocationMessage(null);
    setMirror(null);
    setPhoneActive(false);
    let revision = "";

    if (!rideId || !trackingActive || !desiredSource) return;

    let cancelled = false;
    let pending = false;
    const waitingSince = Date.now();
    let lastFixAt: number | null = null;

    function gpsWarningIsDue() {
      return Date.now() - (lastFixAt ?? waitingSince) >= GPS_WARNING_DELAY_MS;
    }

    async function refreshLocation() {
      if (cancelled || pending) return;
      pending = true;

      try {
        const token = await getAuthToken();
        if (cancelled) return;

        if (!token) {
          setLocationMessage("Please sign in to view live location.");
          return;
        }

        const response = await apiRequest<LiveLocationResponse>(
          `/api/mobile/location/live?rideId=${encodeURIComponent(rideId)}&revision=${encodeURIComponent(revision)}`,
          { token }
        );

        if (cancelled) return;

        if (!response.ok) throw new Error(response.error || "Location temporarily unavailable.");

        if (response.rideId !== rideId) return;

        if (
          !response.trackingActive ||
          (response.rideStatus !== "ACCEPTED" &&
            response.rideStatus !== "IN_ROUTE")
        ) {
          setMapPosition(null);
          setLocationMessage("Live tracking has ended.");
          return;
        }

        const responseSource =
          response.rideStatus === "ACCEPTED" ? "RIDER" : "VEHICLE";

        if (responseSource !== desiredSource) {
          if (responseSource==="VEHICLE" && desiredSource==="RIDER") {
            startedId.current=rideId;
            setRide(prev=>prev?.rideId===rideId ? {...prev,status:tripPhase(prev,rideId)} : prev);
          }
          setMapPosition(null);
          setLocationMessage("Refreshing trip location.");
          return;
        }

        setPhoneActive(responseSource === "VEHICLE" && response.nativeGps === true && Platform.OS === "web");
        if (response.route !== undefined) {
          revision = response.route?.revision ?? "";
          setMirror(response.route ? {...response.route, trip:rideId} : null);
        }
        const livePoint = response.locations.find((item) => item.source === desiredSource);
        const point = livePoint ?? response.lastKnownLocations?.find((item) => item.source === desiredSource);

        if (
          point &&
          Number.isFinite(point.latitude) &&
          Number.isFinite(point.longitude)
        ) {
          setMapPosition((previous) =>
            previous?.trip === rideId && previous.source === responseSource &&
            previous.latitude === point.latitude &&
            previous?.longitude === point.longitude
              ? previous
              : {
                  trip: rideId, source: responseSource,
                  latitude: point.latitude,
                  longitude: point.longitude,
                }
          );

          const timestamp = Date.parse(point.recordedAt);
          lastFixAt = Number.isFinite(timestamp) ? timestamp : null;
          setLocationMessage(!livePoint || gpsWarningIsDue()
            ? "GPS signal unavailable. Showing last known location."
            : null);
        } else {
          setLocationMessage(gpsWarningIsDue()
            ? lastFixAt !== null
              ? "GPS signal unavailable. Showing last known location."
              : "Waiting for a GPS signal."
            : null);
        }
      } catch {
        if (!cancelled) {
          setLocationMessage(gpsWarningIsDue()
            ? lastFixAt !== null
              ? "Unable to refresh GPS. Showing last known location."
              : "Unable to load GPS. Retrying connection."
            : null);
        }
      } finally {
        pending = false;
      }
    }

    void refreshLocation();

    const interval = setInterval(() => {
      void refreshLocation();
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [rideId, trackingActive, desiredSource]);

  return (
    <>
    {sharing && Platform.OS !== "web" && <MeterAwake />}
    {!trackingActive && <DriverMenu />}
    <DriverBookingChatModal visible={chatOpen} conversationId={chatConversationId} prefill={chatPrefill} onClose={closeChat} />
    {trackingActive && <View ref={meterHeader} collapsable={false}
      onLayout={()=>meterHeader.current?.measureInWindow((_x,y)=>setHeaderY(Math.max(0,y)))}
      style={{backgroundColor:"#10233e",paddingHorizontal:12,paddingBottom:8,
        paddingTop:8+Math.max(0,insets.top-headerY),gap:6}}>
      {isAccepted ? <View style={{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:8}}>
        <View style={{flex:1,minWidth:90}}>
          <Text style={{color:"#a7f3d0",fontWeight:"700"}}>Pickup</Text>
          <Text style={{color:"white",fontSize:12}}>Meter off</Text>
        </View>
        {currentRide?.conversationId && <DriverActionButton compact variant="secondary"
          title={currentRide.unreadCount ? "Chat ("+currentRide.unreadCount+")" : "Chat"}
          onPress={()=>{setChatConversationId(currentRide.conversationId);setChatPrefill("");setChatOpen(true);}} />}
        <DriverActionButton compact variant="start" loading={actionBusy}
          title={actionBusy ? "Starting…" : "Start meter"}
          onPress={()=>void performRideAction("start-route")} />
      </View> : <>
      <View style={{flexDirection:"row",alignItems:"center",gap:10}}>
        <View style={{flex:1}}>
          <Text maxFontSizeMultiplier={1.4} style={{color:"#a7f3d0",fontWeight:"700",fontSize:12}}>
            {finishedId===rideId ? "Meter stopped" : "Meter running"}{currentRide?.paymentType==="CASH"?" · Cash −10%":currentRide?.paymentType==="CARD"?" · Card":""}
          </Text>
          <View style={{flexDirection:"row",flexWrap:"wrap",columnGap:10,rowGap:2,alignItems:"center"}}>
            {[meter ? formatDuration(meter.elapsedSeconds) : "Updating…",
              meter ? meter.distanceMiles.toFixed(2)+" mi" : "",
              meter ? formatMoney(meter.fareCents) : ""].map((value,index)=>value ?
              <Text key={index} maxFontSizeMultiplier={1.45} style={{fontVariant:["tabular-nums"],color:"white",fontSize:16,fontWeight:"700"}}>{value}</Text> : null)}
          </View>
        </View>
        {!confirmStop && <Pressable accessibilityRole="button" disabled={actionBusy || finishedId===rideId}
          onPress={()=>setConfirmStop(true)} style={{backgroundColor:"#be123c",borderRadius:12,minHeight:46,justifyContent:"center",paddingHorizontal:14}}>
          <Text maxFontSizeMultiplier={1.25} style={{fontWeight:"700",color:"white"}}>{actionBusy || finishedId===rideId ? "Finishing…" : "Stop meter"}</Text>
        </Pressable>}
      </View>
      {confirmStop && <>
        <Text style={{color:"white"}}>Stop the meter and complete this ride?</Text>
        <View style={{flexDirection:"row",gap:8,flexWrap:"wrap"}}>
          <DriverActionButton variant="secondary" compact title="Keep running" onPress={()=>setConfirmStop(false)} />
          <DriverActionButton variant="complete" compact title="Complete ride" disabled={actionBusy || finishedId===rideId}
            onPress={()=>{setConfirmStop(false);void performRideAction("complete-ride");}} />
        </View>
      </>}
      </>}
      {actionError && <Text accessibilityLiveRegion="polite" style={{color:"#fecaca"}}>{actionError}</Text>}
    </View>}
    <ScrollView ref={tripScroll} onLayout={e=>setViewport(Math.floor(e.nativeEvent.layout.height))}
      style={{ flex: 1, backgroundColor: "#f9fafb" }}
      contentContainerStyle={{
        padding: trackingActive ? 0 : 20,
        paddingTop: trackingActive ? 0 : 16,
        paddingBottom: 48,
      }}
    >
      {!trackingActive ? <>
      <ScreenButton onPress={() => router.canGoBack() ? router.back() : router.replace("/driver")} style={{ marginBottom: 20 }} />

      <Text
        style={{
          fontSize: 28,
          fontWeight: "800",
          color: "#111827",
          marginBottom: 20,
        }}
      >
        Driver trip details
      </Text>

      {currentRide?.conversationId ? (
        <View style={{ marginBottom: 14, alignSelf: "flex-start" }}>
          <DriverActionButton variant="secondary" compact
            title={currentRide.unreadCount > 0 ? `Chat with rider (${currentRide.unreadCount} new)` : "Chat with rider"}
            onPress={() => {
              setChatConversationId(currentRide.conversationId);
              setChatPrefill("");
              setChatOpen(true);
            }} />
        </View>
      ) : null}

      </> : null}
      {loading && !isLive ? <ActivityIndicator size="large" /> : null}

      {error ? (
        <Text style={{ color: "#b91c1c", marginBottom: 16 }}>
          {error}
        </Text>
      ) : null}

      {currentRide ? (
        <>

          {trackingActive ? (
            <View
              style={{
                marginBottom: 14,
                borderWidth: 1,
                borderColor: "#e5e7eb",
                borderRadius: 16,
                padding: trackingActive ? 0 : 14,
                backgroundColor: "#ffffff",
              }}
            >
              {sharing && !!rideId && <BackgroundStatus rideId={rideId} />}
              {sharing && !phoneActive && (gpsNotice || !localFix) && (
                <View style={{flexDirection:"row",alignItems:"center",paddingHorizontal:12,backgroundColor:"#fffbeb"}}>
                  <Text accessibilityLiveRegion="polite" style={{flex:1,color:"#854d0e",fontSize:13}}>
                    {gpsNotice || "Waiting for a fresh vehicle position."}
                  </Text>
                  <Pressable accessibilityRole="button" onPress={() => { chooseExpoBrowser(rideId); setGpsAttempt(n => n + 1); }}
                    style={{padding:14}}>
                    <Text style={{color:"#3730a3",fontWeight:"700"}}>Retry GPS</Text>
                  </Pressable>
                </View>
              )}
              {sharing && <DriverRoute
                actualPickup={actualPickup}
                viewport={viewport} voice={voice} setVoice={setVoice}
                address={isAccepted ? currentRide.originCity : currentRide.destinationCity}
                mirror={isLive && mirror?.trip === rideId && mirror.expires > Date.now() ? mirror : null}
                phoneActive={phoneActive}
                rideId={rideId}
                key={[rideId, desiredSource, currentRide.originLat, currentRide.originLng,
                  currentRide.destinationLat, currentRide.destinationLng].join(":")}
                pickup={isAccepted}
                lat={isAccepted ? currentRide.originLat : currentRide.destinationLat}
                lng={isAccepted ? currentRide.originLng : currentRide.destinationLng}
                fix={!phoneActive && localFix && localFix.trip === rideId && Date.now() - localFix.at <= 15000 ? localFix : null}
                shared={mapPosition && mapPosition.trip === rideId && mapPosition.source === desiredSource ? mapPosition : null}
              />}

              {locationMessage ? (
                <Text
                  style={{
                    color: "#b45309",
                    fontSize: 12,
                    marginTop: 8,
                  }}
                >
                  {desiredSource==="RIDER" ? "Rider location · " : "Vehicle location · "}{locationMessage}
                </Text>
              ) : null}
            </View>
          ) : null}

          {trackingActive && <DriverMenu />}
          {trackingActive && <ScreenButton onPress={() => router.canGoBack() ? router.back() : router.replace("/driver")} />}
          {actionError && !trackingActive ? <Text style={{ color: "#b91c1c", marginBottom: 12 }}>{actionError}</Text> : null}

          {isAccepted || isLive || isCompleted ? (
            <View
              style={{
                marginBottom: 14,
                padding: 16,
                borderWidth: 1,
                borderColor: isLive ? "#86efac" : "#d1d5db",
                borderRadius: 16,
                backgroundColor: isLive ? "#f0fdf4" : "#f9fafb",
              }}
            >
              <View
                style={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 8,
                  marginBottom: 12,
                }}
              >
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 17,
                      fontWeight: "700",
                      color: isLive ? "#166534" : "#111827",
                    }}
                  >
                    {isAccepted ? "Trip meter" : isLive ? "Meter running" : "Final meter"}
                  </Text>

                  {currentRide.paymentType ? (
                    <Text
                      style={{
                        fontSize: 11,
                        fontWeight: "700",
                        color: "#374151",
                        backgroundColor: "#ffffff",
                        borderWidth: 1,
                        borderColor: "#d1d5db",
                        borderRadius: 999,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                      }}
                    >
                      {currentRide.paymentType}
                    </Text>
                  ) : null}
                </View>

                <Text
                  style={{
                    fontSize: 24,
                    fontWeight: "800",
                    color: "#111827",
                    fontVariant: ["tabular-nums"],
                  }}
                >
                  {isAccepted ? "00:00" : meter ? formatDuration(meter.elapsedSeconds) : "—"}
                </Text>
              </View>

              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <View
                  style={{
                    flex: 1,
                    minWidth: 130,
                    padding: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#e5e7eb",
                    backgroundColor: "#ffffff",
                  }}
                >
                  <Text style={{ fontSize: 12, color: "#6b7280" }}>
                    GPS distance
                  </Text>

                  <Text
                    style={{
                      marginTop: 6,
                      fontSize: 22,
                      fontWeight: "800",
                      color: "#111827",
                    }}
                  >
                    {meter ? `${meter.distanceMiles.toFixed(2)} mi` : "—"}
                  </Text>
                </View>

                <View
                  style={{
                    flex: 1,
                    minWidth: 130,
                    padding: 12,
                    borderRadius: 12,
                    borderWidth: 1,
                    borderColor: "#e5e7eb",
                    backgroundColor: "#ffffff",
                  }}
                >
                  <Text style={{ fontSize: 12, color: "#6b7280" }}>
                    {isCompleted ? "Meter fare" : "Estimated fare"}
                  </Text>

                  <Text
                    style={{
                      marginTop: 6,
                      fontSize: 22,
                      fontWeight: "800",
                      color: "#111827",
                    }}
                  >
                    {meter ? formatMoney(meter.fareCents) : "—"}
                  </Text>
                </View>
              </View>

              {!isAccepted && !meter ? (
                <Text style={{ marginTop: 10, fontSize: 12, color: "#b45309" }}>
                  Meter reading temporarily unavailable.
                </Text>
              ) : null}

              {(isAccepted || isLive) && currentRide.paymentType === "CASH" ? (
                <Text style={{ marginTop: 10, fontSize: 12, color: "#166534" }}>
                  Cash discount applies at trip completion.
                </Text>
              ) : null}
              {isAccepted ? (
                <View style={{ marginTop: 14 }}>
                  <Text style={{ color: "#374151", marginBottom: 12 }}>Start the meter when the rider is aboard and the trip begins.</Text>
                </View>
              ) : null}

            </View>
          ) : null}

          {isCompleted ? (
            <View style={{ marginBottom: 14, padding: 16, borderWidth: 1, borderColor: "#d1d5db", borderRadius: 16, backgroundColor: "#ffffff" }}>
              <Text style={{ fontSize: 20, fontWeight: "700", marginBottom: 12 }}>Trip completed</Text>
              <DetailRow label="Ride fare" value={formatMoney(currentRide.fareCents)} />
              <DetailRow label="Tip" value={currentRide.payment ? `${formatMoney(currentRide.payment.tipAmountCents)} (${currentRide.payment.tipStatus ?? "Not selected"})` : "Not available"} />
              <DetailRow label="Payment status" value={currentRide.payment?.status ?? "Not available"} />
              <DetailRow label="Total charged" value={currentRide.payment?.totalChargedCents != null ? formatMoney(currentRide.payment.totalChargedCents) : "Not confirmed"} />
              {currentRide.payment?.capturedAt ? <DetailRow label="Payment captured" value={new Date(currentRide.payment.capturedAt).toLocaleString()} /> : null}
              {currentRide.paymentType==="CASH" && <ReportCash key={currentRide.rideId}
                rideId={currentRide.rideId} completed={currentRide.tripCompletedAt}
                done={()=>setRefreshKey(v=>v+1)} />}
              {currentRide.bookingId ? (
                <DriverActionButton
                  title="View receipt" compact variant="primary"
                  onPress={() => router.push(`/driver/receipt/${encodeURIComponent(currentRide.bookingId!)}`)}
                />
              ) : <Text style={{ color: "#6b7280" }}>Receipt unavailable for this ride.</Text>}
            </View>
          ) : null}

          <DetailRow label={actualPickup ? "Booked pickup" : "Pickup"} value={currentRide.originCity} />
          {actualPickup && <DetailRow label="Actual pickup (meter start)"
            value={actualPickup.latitude.toFixed(5)+", "+actualPickup.longitude.toFixed(5)+
              " · "+(actualPickup.yards<301 ? "Over 300" : Math.round(actualPickup.yards))+" yd from booked pickup"} />}
          <DetailRow
            label="Destination"
            value={currentRide.destinationCity}
          />
          <DetailRow
            label="Rider"
            value={currentRide.riderName ?? "Not available"}
          />
          <DetailRow label="Ride status" value={currentRide.status} />
          <DetailRow
            label="Departure"
            value={new Date(currentRide.departureTime).toLocaleString()}
          />
          <DetailRow
            label="Payment method"
            value={currentRide.paymentType ?? "Not available"}
          />

          {!isLive && !isCompleted ? (
            <DetailRow
              label="Fare"
              value={formatMoney(currentRide.fareCents)}
            />
          ) : null}

          {!isLive && !isCompleted ? (
            <DetailRow
              label="Estimated route distance"
              value={
                currentRide.distanceMiles != null
                  ? `${currentRide.distanceMiles.toFixed(2)} miles`
                  : "Not available"
              }
            />
          ) : null}

          <DetailRow
            label="Unread messages"
            value={String(currentRide.unreadCount)}
          />
          <DetailRow
            label="Trip started"
            value={
              currentRide.tripStartedAt
                ? new Date(currentRide.tripStartedAt).toLocaleString()
                : "Not started"
            }
          />
          <DetailRow
            label="Trip completed"
            value={
              currentRide.tripCompletedAt
                ? new Date(currentRide.tripCompletedAt).toLocaleString()
                : "Not completed"
            }
          />
        </>
      ) : null}
    </ScrollView>
    </>
  );
}