import { useMemo, useEffect, useRef, useState } from "react";
import { interchangeCamera } from "./navigation";
import { AppState, Pressable, StyleSheet, View } from "react-native";
import { Text } from "./DisplaySize";
import MapView, { Marker, Polyline } from "react-native-maps";

type MapPoint = { latitude: number; longitude: number };
type Props = {
  navigation?: { heading: number | null; near: boolean; highway: boolean; trace?: {path:MapPoint[];arrowAt:number}|null; junctionPoint?: {latitude:number; longitude:number; meters:number} };
  line?: MapPoint[];
  actualPickup?: MapPoint | null;
  target?: MapPoint | null;
  pickup?: boolean;
  riderOnly?: boolean;
  rider?: MapPoint | null;

  location: { latitude: number; longitude: number } | null;
  height?: number;
};

function MovingMarker({point,person,arrow,neutral}:{arrow?:boolean;neutral?:boolean;point:MapPoint;person:boolean}) {
  return <Marker coordinate={point} anchor={{x:0.5,y:0.5}} title={person?"Rider GPS":"Vehicle"} zIndex={5}>
    <View collapsable={false} style={{borderWidth:3,borderColor:person?"#d97706":"#2563eb",backgroundColor:"white",width:42,height:42,borderRadius:21,alignItems:"center",justifyContent:"center"}}>
      <Text allowFontScaling={false} style={{fontSize:23,color:"#1d4ed8"}}>{arrow?"▲":person?"🚶":neutral?"●":"🚙"}</Text>
    </View>
  </Marker>;
}

export default function VehicleTrackingMap({ actualPickup, location, height = 280, line, target, pickup, rider, riderOnly, navigation }: Props) {
  const map = useRef<MapView | null>(null);
  const [ready, setReady] = useState(false);
  const [paused, pause] = useState(false);
  const [revision, refresh] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const driving = !!navigation;
  const {heading, near, highway, junctionPoint} = navigation ?? {};
  const [mapWidth,setMapWidth]=useState(360);
  const trace=navigation?.trace;
  const frame=useMemo(()=>trace && location && !paused
    ? interchangeCamera(trace,location,heading ?? 0,mapWidth,height) : null,
    [trace,location,paused,heading,mapWidth,height]);
  const rampDistance=junctionPoint?.meters;
  const latitude = location?.latitude;
  const longitude = location?.longitude;
  const valid = latitude != null && longitude != null &&
    Number.isFinite(latitude) && Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;

  function center() {
    clearTimeout(timer.current);
    pause(false);
    refresh(n=>n+1);
  }
  function explore() {
    pause(true);
    clearTimeout(timer.current);
    if (driving) timer.current=setTimeout(center, 12000);
  }
  useEffect(()=>{
    const sub=driving ? AppState.addEventListener("change", state=>{
      if (state==="active") center();
    }) : undefined;
    return ()=>{ sub?.remove(); clearTimeout(timer.current); };
  },[driving]);
  useEffect(()=>{
    if (!valid || latitude == null || longitude == null) {
      pause(false);
      setReady(false);
      return;
    }
    if (!ready || paused) return;
    if (!driving) {
      map.current?.setCamera({center:{latitude,longitude}, ...(revision && target ? {altitude:460,zoom:17} : {})});
      return;
    }
    if (frame) {
      map.current?.setCamera(frame.camera);
      return;
    }
    const angle=(heading ?? 0)*Math.PI/180;
    // Retain context past the decision instead of zooming in on the vehicle.
    const span=rampDistance==null ? 0 : Math.max(400,2.3*rampDistance+230);
    const lead=heading == null ? 0 : span ? Math.min(span*0.19,280) : near ? 22 : highway ? 85 : 40;
    const centerPoint={
      latitude: latitude+lead*Math.cos(angle)/111320,
      longitude: longitude+lead*Math.sin(angle)/(111320*Math.max(0.1,Math.cos(latitude*Math.PI/180)))
    };
    map.current?.setCamera({center:centerPoint,heading:heading ?? 0,pitch:0,
      altitude:span ? span*1.35 : near ? 330 : highway ? 1150 : 580, zoom:span ? 17-Math.log2(span/400) : near ? 17.5 : highway ? 15.5 : 16.5});
  },[ready,valid,latitude,longitude,driving,heading,near,highway,rampDistance,frame,paused,revision,height,!!target]);

  if (!valid || !location) {
    return <View style={[styles.waiting, { height }]}>
      <Text style={styles.message}>Waiting for a GPS position…</Text>
    </View>;
  }
  return <View onLayout={e=>setMapWidth(e.nativeEvent.layout.width)} style={[styles.container, { height }]}>
    <MapView
      userInterfaceStyle={driving ? "dark" : undefined} ref={map} style={StyleSheet.absoluteFill}
      initialRegion={{ ...location, latitudeDelta: 0.0036, longitudeDelta: 0.0036 }}
      onPanDrag={explore} rotateEnabled={!driving}
      onMapReady={() => setReady(true)} showsUserLocation={false} showsCompass>
      {!frame && junctionPoint && !paused && rampDistance!=null && rampDistance>55 &&
        <Marker coordinate={{latitude:junctionPoint.latitude,longitude:junctionPoint.longitude}}
          anchor={{x:0.5,y:0.5}} title="Upcoming junction">
          <View collapsable={false} style={{width:19,height:19,borderRadius:10,
            borderWidth:4,borderColor:"white",backgroundColor:"#4f46e5"}} />
        </Marker>}
      {line && line.length > 1 ? <Polyline coordinates={line} strokeColor={frame ? "#46758e" : driving ? "#60adff" : "#4f46e5"} strokeWidth={5} /> : null}
      {frame && trace && <Polyline coordinates={trace.path} strokeColor="#05364c" strokeWidth={13} zIndex={2} />}
      {frame && trace && <Polyline coordinates={trace.path} strokeColor="#20e5f4" strokeWidth={8} zIndex={3} />}
      {frame && frame.arrow.length===3 && <Polyline coordinates={frame.arrow} strokeColor="#043245" strokeWidth={9} zIndex={4} />}
      {frame && frame.arrow.length===3 && <Polyline coordinates={frame.arrow} strokeColor="#ffffff" strokeWidth={5} zIndex={5} />}
      {actualPickup && !pickup ? <Marker coordinate={{latitude:actualPickup.latitude,longitude:actualPickup.longitude}}
        title="Actual pickup" description="Vehicle location at meter start" pinColor="#7c3aed" /> : null}
      {target ? <Marker coordinate={target} title={pickup ? "Pickup" : "Destination"} pinColor={pickup ? "#059669" : "#dc2626"} /> : null}
      {rider ? <MovingMarker point={rider} person /> : null}
      <MovingMarker point={location} neutral={driving} arrow={!paused && heading != null && !riderOnly} person={!!riderOnly} />
    </MapView>
    {line?.length ? <Pressable accessibilityRole="button" accessibilityLabel="Show full route"
      style={[styles.center, { right: undefined, left: 10, bottom: undefined, top: 10 }]}
      onPress={() => {
        explore();
        map.current?.fitToCoordinates(actualPickup && !pickup ? [actualPickup,...line] : line, { edgePadding: { top: 55, bottom: 65, left: 35, right: 35 }, animated: true });
      }}>
      <Text style={styles.centerText}>Overview</Text>
    </Pressable> : null}
    <Pressable accessibilityRole="button" accessibilityLabel="Center map on shared location"
      onPress={center} style={[styles.center, driving && {bottom:48}]}>
      <Text style={styles.centerText}>Recenter</Text>
    </Pressable>
  </View>;
}
const styles = StyleSheet.create({
  container: { borderRadius: 14, overflow: "hidden", backgroundColor: "#e5e7eb" },
  waiting: { borderRadius: 14, backgroundColor: "#f1f5f9", justifyContent: "center", alignItems: "center", padding: 16 },
  message: { color: "#64748b", fontSize: 14, textAlign: "center" },
  center: { position: "absolute", right: 12, bottom: 28, minHeight:46, justifyContent:"center", backgroundColor:"#fff", borderWidth:1, borderColor:"#cbd5e1", borderRadius:16, paddingHorizontal:14, paddingVertical:9 },
  centerText: { color: "#1d4ed8", fontSize: 13, fontWeight: "600" },
});
