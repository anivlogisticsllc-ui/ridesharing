import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "./DisplaySize";
import MapView, { Marker, Polyline } from "react-native-maps";

type MapPoint = { latitude: number; longitude: number };
type Props = {
  line?: MapPoint[];
  target?: MapPoint | null;
  pickup?: boolean;
  riderOnly?: boolean;
  rider?: MapPoint | null;

  location: { latitude: number; longitude: number } | null;
  height?: number;
};

function MovingMarker({point,person}:{point:MapPoint;person:boolean}) {
  return <Marker coordinate={point} anchor={{x:0.5,y:0.5}} title={person?"Rider GPS":"Vehicle"} zIndex={5}>
    <View collapsable={false} style={{borderWidth:3,borderColor:person?"#d97706":"#2563eb",backgroundColor:"white",width:42,height:42,borderRadius:21,alignItems:"center",justifyContent:"center"}}>
      <Text allowFontScaling={false} style={{fontSize:23}}>{person?"🚶":"🚙"}</Text>
    </View>
  </Marker>;
}

export default function VehicleTrackingMap({ location, height = 280, line, target, pickup, rider, riderOnly }: Props) {
  const map = useRef<MapView | null>(null);
  const [ready, setReady] = useState(false);
  const following = useRef(true);
  const latitude = location?.latitude;
  const longitude = location?.longitude;
  const valid = latitude != null && longitude != null &&
    Number.isFinite(latitude) && Number.isFinite(longitude) &&
    Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;

  function center() {
    following.current = true;
    if (valid && location) map.current?.setCamera({ center: { latitude: location.latitude, longitude: location.longitude }, ...(target ? { altitude: 460, zoom: 17 } : {}) });
  }

  useEffect(() => {
    if (!valid || latitude == null || longitude == null) {
      following.current = true;
      setReady(false);
      return;
    }
    if (ready && following.current) {
      map.current?.setCamera({ center: { latitude, longitude } });
    }
  }, [ready, valid, latitude, longitude]);

  if (!valid || !location) {
    return <View style={[styles.waiting, { height }]}>
      <Text style={styles.message}>Waiting for a GPS position…</Text>
    </View>;
  }
  return <View style={[styles.container, { height }]}>
    <MapView ref={map} style={StyleSheet.absoluteFill}
      initialRegion={{ ...location, latitudeDelta: 0.0036, longitudeDelta: 0.0036 }}
      onPanDrag={() => { following.current = false; }}
      onMapReady={() => setReady(true)} showsUserLocation={false} showsCompass>
      {line && line.length > 1 ? <Polyline coordinates={line} strokeColor="#4f46e5" strokeWidth={5} /> : null}
      {target ? <Marker coordinate={target} title={pickup ? "Pickup" : "Destination"} pinColor={pickup ? "#059669" : "#dc2626"} /> : null}
      {rider ? <MovingMarker point={rider} person /> : null}
      <MovingMarker point={location} person={!!riderOnly} />
    </MapView>
    {line?.length ? <Pressable accessibilityRole="button" accessibilityLabel="Show full route"
      style={[styles.center, { right: undefined, left: 10, bottom: undefined, top: 10 }]}
      onPress={() => {
        following.current = false;
        map.current?.fitToCoordinates(line, { edgePadding: { top: 55, bottom: 65, left: 35, right: 35 }, animated: true });
      }}>
      <Text style={styles.centerText}>Overview</Text>
    </Pressable> : null}
    <Pressable accessibilityRole="button" accessibilityLabel="Center map on shared location"
      onPress={center} style={styles.center}>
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
