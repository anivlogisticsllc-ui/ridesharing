import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import MapView, { Marker } from "react-native-maps";

type Props = {
  location: { latitude: number; longitude: number } | null;
  height?: number;
};

export default function VehicleTrackingMap({ location, height = 280 }: Props) {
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
    if (valid && location) map.current?.setCamera({ center: location });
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
      initialRegion={{ ...location, latitudeDelta: 0.008, longitudeDelta: 0.008 }}
      onPanDrag={() => { following.current = false; }}
      onMapReady={() => setReady(true)} showsUserLocation={false} showsCompass>
      <Marker coordinate={location} pinColor="#2563eb" />
    </MapView>
    <Pressable accessibilityRole="button" accessibilityLabel="Center map on shared location"
      onPress={center} style={styles.center}>
      <Text style={styles.centerText}>Center map</Text>
    </Pressable>
  </View>;
}
const styles = StyleSheet.create({
  container: { borderRadius: 14, overflow: "hidden", backgroundColor: "#e5e7eb" },
  waiting: { borderRadius: 14, backgroundColor: "#f1f5f9", justifyContent: "center", alignItems: "center", padding: 16 },
  message: { color: "#64748b", fontSize: 14, textAlign: "center" },
  center: { position: "absolute", right: 10, bottom: 10, backgroundColor: "#ffffff", borderRadius: 10, padding: 12 },
  centerText: { color: "#1d4ed8", fontSize: 13, fontWeight: "600" },
});
